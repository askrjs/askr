import { readCookie } from "./auth-cookie";
import { codeChallenge, randomString } from "./oidc-crypto";
import { requestOidcToken } from "./oidc-token";
import { providerPolicy, resourceName, scopeList } from "./provider-definition";
import {
  configurationError,
  InteractionRequiredError,
  ProviderSessionError,
} from "./provider-session-error";
import {
  boundedInteger,
  checkCancellation,
  memoryAuthority,
  sessionSealer,
  waitFor,
} from "./provider-session-storage";
import {
  confidentialAuthentication,
  discoveryCache,
  exchangeProviderTokens,
  providerMetadata,
  providerTransport,
  validateProviderIdentity,
} from "./provider-session-oidc";
import type { AuthContext, Principal } from "./model";
import type {
  ProviderDefinition,
  ProviderSession,
  ProviderSessionOptions,
  ProviderSessionRecord,
} from "./provider-session-types";

const sessionCookie = "__Host-askr-session";
/** How long a refresh may still answer after its session has ended, and a revocation may take. */
const abandonedRefreshMs = 10_000;
/** The value of a session record retired by a logout that asked for revocation. */
const retiredForRevocation = "revoke";
const callbackParameters: ReadonlySet<string> = new Set([
  "state",
  "code",
  "error",
  "error_description",
  "error_uri",
  "session_state",
  "iss",
  "user",
]);
const transactionCookie = (provider: string) => `__Host-askr-txn-${provider}`;
const anonymous: AuthContext = Object.freeze({
  authenticated: false,
  principal: null,
  session: null,
  tenant: null,
});
interface Grant {
  resource?: string;
  scopes: readonly string[];
  accessToken: string;
  expiresAt: number;
}
interface Authority {
  kind: "authority";
  id: string;
  epoch: string;
  generation: number;
  expiresAt: number;
  provider?: string;
  fingerprint?: string;
  principal?: Principal;
  nonce?: string;
  refreshToken?: string;
  refreshing?: string;
  accountCheckedAt?: number;
  identityScopes: readonly string[];
  grants: readonly Grant[];
  pending: readonly string[];
  pendingUntil?: number;
}
interface Transaction {
  kind: "transaction";
  id: string;
  authorityId: string;
  epoch: string;
  generation: number;
  provider: string;
  fingerprint: string;
  state: string;
  nonce: string;
  verifier: string;
  createdAt: number;
  expiresAt: number;
  returnTo: string;
  resource?: string;
  scopes: readonly string[];
}
interface LocatedAuthority {
  record: ProviderSessionRecord;
  value: Authority;
}
type AccountCheckResult =
  | { readonly kind: "active"; readonly authority: LocatedAuthority }
  | { readonly kind: "retired"; readonly authority: Authority };
interface Issuance {
  name: string;
  line: string;
  id?: string;
  epoch?: string;
  revision?: number;
  generation?: number;
  retired?: boolean;
  expiresAt?: number;
}
interface RequestState {
  pending: Map<string, Issuance>;
  ownedLines: Set<string>;
}

function localPath(value: string, origin: string): string {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.length > 2048 ||
    /[\\\s\x00-\x1f\x7f]/u.test(value)
  )
    throw configurationError();
  const url = new URL(value, origin);
  // Removing dot segments can leave a pathname that starts with `//`, which
  // names another host once it is used on its own.
  if (url.origin !== origin || url.pathname.startsWith("//")) throw configurationError();
  return `${url.pathname}${url.search}${url.hash}`;
}
function cookieLine(
  name: string,
  value: string,
  age: number,
  sameSite: "Lax" | "None" = "Lax",
): string {
  const line = `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${Math.max(0, Math.floor(age))}`;
  if (new TextEncoder().encode(line).length > 3800)
    throw new ProviderSessionError("session-oversize");
  return line;
}

/** Confidential provider sessions share one atomic authority and one application cookie. */
export function createProviderSession(options: ProviderSessionOptions): ProviderSession {
  if (
    !options ||
    !options.session ||
    !Array.isArray(options.providers) ||
    !options.providers.length ||
    options.providers.length > 32
  )
    throw configurationError();
  let origin: string;
  try {
    const url = new URL(options.origin);
    if (url.protocol !== "https:" || url.origin !== options.origin) throw new Error();
    origin = url.origin;
  } catch {
    throw configurationError();
  }
  const providers = new Map<string, ProviderDefinition>();
  for (const provider of options.providers) {
    providerPolicy(provider);
    if (providers.has(provider.id)) throw configurationError();
    providers.set(provider.id, provider);
  }
  const maxAge = boundedInteger(options.session.maxAgeSeconds, 28_800, 1, 2_592_000);
  const leeway = boundedInteger(options.session.leewaySeconds, 30, 0, 300);
  const transactionTtl = boundedInteger(options.transactionTtlSeconds, 300, 1, 600);
  const clockSkew = boundedInteger(options.clockSkewSeconds, 60, 0, 300);
  const maxEntries = boundedInteger(options.session.maxEntries, 10_000, 1, 1_000_000);
  if (
    (options.clock !== undefined && typeof options.clock !== "function") ||
    (options.fetch !== undefined && typeof options.fetch !== "function") ||
    (options.onSignIn !== undefined && typeof options.onSignIn !== "function")
  )
    throw configurationError();
  const clock = options.clock ?? Date.now;
  const now = () => {
    let value: number;
    try {
      value = clock();
    } catch {
      throw configurationError();
    }
    if (!Number.isSafeInteger(value) || value < 0) throw configurationError();
    return value;
  };
  now();
  const sealer = sessionSealer(origin, options.session.secrets);
  const store = options.session.store ?? memoryAuthority(maxEntries, now);
  if (
    !store ||
    [store.read, store.compareAndSwap, store.withLock].some(
      (method) => typeof method !== "function",
    )
  )
    throw configurationError();
  const fetcher = options.fetch ?? globalThis.fetch;
  const onSignIn = options.onSignIn;
  const postLogout = options.postLogoutRedirects ?? ["/"];
  if (!Array.isArray(postLogout) || !postLogout.length || postLogout.length > 32)
    throw configurationError();
  const logoutPaths = new Set(Array.from(postLogout, (path) => localPath(path, origin)));
  const lifetime = new AbortController();
  const discovery = discoveryCache(now);
  const identityExpired = Symbol("identity-expired");
  const signedOutForRevocation = Symbol("signed-out-for-revocation");
  const identities = new Map<string, { controller: AbortController; expiresAt: number }>();
  const transactions = new Map<string, AbortController>();
  const requests = new WeakMap<Request, RequestState>();
  const renewals = new Map<
    string,
    Promise<{ authority: LocatedAuthority; token: string; expiresAt: number }>
  >();
  const accountChecks = new Map<string, Promise<AccountCheckResult>>();
  let closed = false;
  const live = () => {
    if (closed) throw new ProviderSessionError("closed");
    const time = now();
    for (const [key, owner] of identities)
      if (owner.expiresAt <= time) {
        identities.delete(key);
        owner.controller.abort(identityExpired);
      }
  };
  const composed = (...signals: (AbortSignal | undefined)[]) =>
    AbortSignal.any([
      lifetime.signal,
      ...signals.filter((signal): signal is AbortSignal => signal !== undefined),
    ]);
  const identitySignal = (authority: Authority) => {
    const key = `${authority.id}:${authority.epoch}`;
    let owner = identities.get(key);
    if (!owner) {
      owner = { controller: new AbortController(), expiresAt: authority.expiresAt };
      identities.set(key, owner);
    } else owner.expiresAt = authority.expiresAt;
    return owner.controller.signal;
  };
  const retireLocal = (authority: Authority, reason?: symbol) => {
    const key = `${authority.id}:${authority.epoch}`;
    identities.get(key)?.controller.abort(reason);
    identities.delete(key);
  };
  const currentProvider = (id: string) => {
    const provider = providers.get(id);
    if (!provider) throw configurationError();
    return provider;
  };
  const state = (request: Request) => {
    let value = requests.get(request);
    if (!value) {
      value = { pending: new Map(), ownedLines: new Set() };
      requests.set(request, value);
    }
    return value;
  };
  const stage = (request: Request, issuance: Issuance) => {
    const value = state(request);
    // One request may publish only its latest application-session owner.
    if (issuance.name === sessionCookie && issuance.id !== undefined) {
      for (const [name, previous] of value.pending)
        if (previous.id !== undefined && previous.id !== issuance.id) value.pending.delete(name);
    }
    value.pending.set(issuance.name, issuance);
    value.ownedLines.add(issuance.line);
  };
  const clearTransaction = (
    request: Request,
    provider: ProviderDefinition,
    owner: Pick<Issuance, "id" | "epoch" | "generation" | "revision" | "retired"> = {},
  ) =>
    stage(request, {
      ...owner,
      name: transactionCookie(provider.id),
      line: cookieLine(
        transactionCookie(provider.id),
        "",
        0,
        provider.responseMode === "form_post" ? "None" : "Lax",
      ),
    });
  async function stored<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
    live();
    checkCancellation(signal);
    try {
      const value = await waitFor(operation(), signal);
      live();
      checkCancellation(signal);
      return value;
    } catch (error) {
      live();
      checkCancellation(signal);
      if (error instanceof ProviderSessionError || error instanceof InteractionRequiredError)
        throw error;
      throw new ProviderSessionError("store-unavailable");
    }
  }
  async function record(id: string, signal: AbortSignal) {
    const result = await stored(() => store.read(id, { signal }), signal);
    if (
      result !== null &&
      (!Number.isSafeInteger(result.revision) ||
        result.revision < 0 ||
        !Number.isSafeInteger(result.expiresAt) ||
        typeof result.retired !== "boolean" ||
        (result.value !== null && typeof result.value !== "string"))
    )
      throw new ProviderSessionError("store-unavailable");
    return result;
  }
  async function loadAuthority(id: string, signal: AbortSignal): Promise<LocatedAuthority | null> {
    const item = await record(id, signal);
    if (!item || item.retired || item.expiresAt <= now()) return null;
    const value = await waitFor(sealer.open<Authority>("authority", item.value), signal);
    if (
      !value ||
      value.kind !== "authority" ||
      value.id !== id ||
      typeof value.epoch !== "string" ||
      !Number.isSafeInteger(value.generation) ||
      value.expiresAt <= now() ||
      !Array.isArray(value.identityScopes) ||
      !Array.isArray(value.grants) ||
      !Array.isArray(value.pending)
    )
      return null;
    if (
      value.provider &&
      (!providers.has(value.provider) ||
        value.fingerprint !== providerPolicy(currentProvider(value.provider)).fingerprint)
    )
      return null;
    return { record: item, value };
  }
  async function requestAuthority(
    request: Request,
    signal: AbortSignal,
  ): Promise<LocatedAuthority | null> {
    const locator = await waitFor(
      sealer.open<{ id: string; epoch: string; revision: number }>(
        sessionCookie,
        readCookie(request.headers.get("cookie"), sessionCookie),
      ),
      signal,
    );
    if (
      !locator ||
      typeof locator.id !== "string" ||
      typeof locator.epoch !== "string" ||
      !Number.isSafeInteger(locator.revision) ||
      locator.revision < 0
    )
      return null;
    const authority = await loadAuthority(locator.id, signal);
    return authority &&
      authority.value.epoch === locator.epoch &&
      locator.revision <= authority.record.revision
      ? authority
      : null;
  }
  async function sessionIssuance(
    authority: Authority,
    revision: number,
    signal: AbortSignal,
  ): Promise<Issuance> {
    const value = await waitFor(
      sealer.seal(sessionCookie, {
        id: authority.id,
        epoch: authority.epoch,
        revision,
        generation: authority.generation,
      }),
      signal,
    );
    return {
      name: sessionCookie,
      line: cookieLine(sessionCookie, value, (authority.expiresAt - now()) / 1000),
      id: authority.id,
      epoch: authority.epoch,
      revision,
      expiresAt: authority.expiresAt,
    };
  }
  async function commitAuthority(
    previous: LocatedAuthority | null,
    value: Authority,
    signal: AbortSignal,
    grantExpiresAt?: number,
  ) {
    const revision = previous ? previous.record.revision + 1 : 0;
    const sealed = await waitFor(sealer.seal("authority", value), signal);
    const issuance = await sessionIssuance(value, revision, signal);
    checkCancellation(signal);
    const next = {
      revision,
      expiresAt: Math.max(
        previous?.record.expiresAt ?? 0,
        value.expiresAt + 300_000,
        (value.pendingUntil ?? 0) + 300_000,
      ),
      retired: false,
      value: sealed,
    };
    if (
      !(await stored(() => {
        if (grantExpiresAt !== undefined) requireLiveAccessToken(grantExpiresAt);
        return store.compareAndSwap(value.id, previous?.record.revision ?? null, next, { signal });
      }, signal))
    )
      throw new ProviderSessionError("invalid-transaction");
    return { authority: { record: next, value }, issuance };
  }
  async function consume(
    id: string,
    item: ProviderSessionRecord,
    signal: AbortSignal,
    value: string | null = null,
  ) {
    return stored(
      () =>
        store.compareAndSwap(
          id,
          item.revision,
          { revision: item.revision + 1, expiresAt: item.expiresAt, retired: true, value },
          { signal },
        ),
      signal,
    );
  }
  async function currentTransaction(transaction: Transaction, signal: AbortSignal) {
    live();
    checkCancellation(signal);
    if (transaction.expiresAt <= now()) throw new ProviderSessionError("invalid-transaction");
    const current = await loadAuthority(transaction.authorityId, signal);
    if (
      !current ||
      current.value.epoch !== transaction.epoch ||
      current.value.generation !== transaction.generation
    )
      throw new ProviderSessionError("invalid-transaction");
    return current;
  }
  function requestedScopes(
    provider: ProviderDefinition,
    resource: string | undefined,
    value: readonly string[] | undefined,
  ): readonly string[] {
    const target =
      resource === undefined
        ? undefined
        : provider.capabilities.resources.find(
            (candidate) => candidate.resource === resourceName(resource),
          );
    if (resource !== undefined && !target) throw configurationError();
    const scopes = scopeList(value ?? (target ? target.scopes : provider.identityScopes));
    const allowed = target ? target.scopes : provider.identityScopes;
    if (!scopes.length || scopes.some((scope) => !allowed.includes(scope)))
      throw configurationError();
    return scopes;
  }
  function interaction(
    provider: ProviderDefinition,
    resource: string | undefined,
    scopes: readonly string[],
    reason: "login" | "consent" = "login",
  ) {
    return new InteractionRequiredError({ provider: provider.id, resource, scopes, reason });
  }
  async function callbackFields(
    request: Request,
    provider: ProviderDefinition,
    signal: AbortSignal,
  ): Promise<URLSearchParams> {
    const url = new URL(request.url);
    if (url.origin !== origin || url.pathname !== `/auth/callback/${provider.id}` || url.hash)
      throw new ProviderSessionError("invalid-callback");
    const declaredLength = request.headers.get("content-length");
    if (
      declaredLength !== null &&
      (!/^\d+$/u.test(declaredLength) ||
        !Number.isSafeInteger(Number(declaredLength)) ||
        Number(declaredLength) > 32_768)
    )
      throw new ProviderSessionError("invalid-callback");
    let fields: URLSearchParams;
    if (provider.responseMode === "query") {
      if (request.method !== "GET" || url.search.length > 32_768)
        throw new ProviderSessionError("invalid-callback");
      fields = url.searchParams;
    } else {
      if (
        request.method !== "POST" ||
        url.search ||
        !/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/iu.test(
          request.headers.get("content-type") ?? "",
        )
      )
        throw new ProviderSessionError("invalid-callback");
      const reader = request.body?.getReader();
      if (!reader) throw new ProviderSessionError("invalid-callback");
      let size = 0;
      const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          const next = await waitFor(reader.read(), signal);
          if (next.done) break;
          size += next.value.length;
          if (size > 32_768) {
            void reader.cancel().catch(() => undefined);
            throw new ProviderSessionError("invalid-callback");
          }
          chunks.push(next.value);
        }
      } catch {
        checkCancellation(signal);
        void reader.cancel().catch(() => undefined);
        throw new ProviderSessionError("invalid-callback");
      } finally {
        if (signal.aborted) void reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      try {
        fields = new URLSearchParams(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        throw new ProviderSessionError("invalid-callback");
      }
    }
    const names = [...fields.keys()];
    // RFC 6749 section 3.1 forbids repeating any parameter, recognised or not.
    if (names.length > 32 || new Set(names).size !== names.length)
      throw new ProviderSessionError("invalid-callback");
    // RFC 6749 section 4.1.2 requires ignoring unrecognised parameters. They are
    // dropped here so that nothing later can read, store or forward them.
    return new URLSearchParams([...fields].filter(([name]) => callbackParameters.has(name)));
  }
  async function requireIdentity(
    original: Authority,
    signal: AbortSignal,
    provider: ProviderDefinition,
    resource: string | undefined,
    scopes: readonly string[],
  ) {
    live();
    checkCancellation(signal);
    const current = await loadAuthority(original.id, signal);
    if (
      !current ||
      current.value.epoch !== original.epoch ||
      current.value.provider !== provider.id ||
      current.value.fingerprint !== providerPolicy(provider).fingerprint ||
      !current.value.principal
    )
      throw interaction(provider, resource, scopes);
    return current;
  }
  const grantFor = (authority: Authority, resource: string, scopes: readonly string[]) =>
    authority.grants.find(
      (grant) =>
        grant.resource === resource &&
        scopes.length === grant.scopes.length &&
        scopes.every((scope, index) => scope === grant.scopes[index]),
    );
  const usable = (grant: Grant | undefined) =>
    grant !== undefined && grant.expiresAt - leeway * 1000 > now();
  function requireLiveAccessToken(expiresAt: number) {
    if (expiresAt <= now()) throw new ProviderSessionError("provider-unavailable");
  }
  function deliverToken(
    request: Request,
    authority: LocatedAuthority,
    provider: ProviderDefinition,
    resource: string,
    scopes: readonly string[],
    token: string,
    expiresAt: number,
    signal: AbortSignal,
    issuance?: Issuance,
  ) {
    return stored(
      () =>
        store.withLock(
          `authority:${authority.value.id}`,
          async () => {
            // A read can capture live state and resolve after retirement. Hold the
            // same lock as logout/replacement through the read and synchronous use.
            // Grants can survive unrelated revision changes, such as another audience
            // renewing; reload the identity under the lock instead of rejecting an
            // unchanged grant.
            const checked = await requireIdentity(
              authority.value,
              signal,
              provider,
              resource,
              scopes,
            );
            const current = await record(checked.value.id, signal);
            if (
              !current ||
              current.retired ||
              current.expiresAt <= now() ||
              current.revision !== checked.record.revision ||
              current.value !== checked.record.value
            )
              throw interaction(provider, resource, scopes);
            const grant = grantFor(checked.value, resource, scopes);
            if (grant?.accessToken !== token || grant.expiresAt !== expiresAt)
              throw interaction(provider, resource, scopes);
            requireLiveAccessToken(expiresAt);
            checkCancellation(signal);
            // A cookie sealed for an older revision is stale; `finalize` would drop it.
            if (issuance && checked.record.revision === authority.record.revision)
              stage(request, issuance);
            return token;
          },
          { signal },
        ),
      signal,
    );
  }

  async function revokeToken(
    provider: ProviderDefinition,
    transport: typeof fetch,
    endpoint: string,
    token: string,
    hint: "refresh_token" | "access_token",
    signal: AbortSignal,
  ) {
    const authentication = await confidentialAuthentication(provider, now(), signal);
    const response = await requestOidcToken(
      transport,
      endpoint,
      provider.clientId,
      new URLSearchParams({ token, token_type_hint: hint, client_id: provider.clientId }),
      authentication,
      signal,
    );
    if (!response.ok) throw new ProviderSessionError("provider-unavailable");
  }
  /**
   * Sends a refresh grant. A logout with `revoke: true` does not cancel the request at once: the
   * provider may already have issued a replacement refresh token, and only the answer names it.
   * Every other end of the session, and `close()`, cancels it.
   */
  async function exchangeRefreshToken(
    provider: ProviderDefinition,
    endpoint: string,
    body: URLSearchParams,
    scopes: readonly string[],
    authentication: Awaited<ReturnType<typeof confidentialAuthentication>>,
    signal: AbortSignal,
    current: () => Promise<void>,
    resource?: string,
  ) {
    const exchange = (transport: typeof fetch, until: AbortSignal) =>
      exchangeProviderTokens(
        provider,
        transport,
        endpoint,
        body,
        scopes,
        authentication,
        until,
        resource,
      );
    if (!provider.capabilities.revocation)
      return exchange(providerTransport(fetcher, signal, current), signal);
    await current();
    checkCancellation(signal);
    const late = new AbortController();
    const until = composed(late.signal);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = () => {
      if (signal.reason !== signedOutForRevocation) late.abort();
      else timer = setTimeout(() => late.abort(), abandonedRefreshMs);
    };
    signal.addEventListener("abort", ended, { once: true });
    try {
      return await exchange(
        providerTransport(fetcher, until, async () => {}),
        until,
      );
    } finally {
      signal.removeEventListener("abort", ended);
      clearTimeout(timer);
    }
  }
  /**
   * Revokes a replacement refresh token that could not be stored because its session was signed
   * out with `revoke: true`. Otherwise the token is dropped: revoking it ends, at some providers,
   * every grant of the user. Runs on its own: the caller's answer neither waits for it nor
   * depends on it.
   */
  function revokeAbandoned(
    provider: ProviderDefinition,
    authorityId: string,
    spent: string,
    issued: string | undefined,
    endpoint: string | undefined,
  ): void {
    if (!provider.capabilities.revocation || issued === undefined || issued === spent) return;
    void (async () => {
      const signal = composed(AbortSignal.timeout(abandonedRefreshMs));
      if ((await record(authorityId, signal))?.value !== retiredForRevocation) return;
      const transport = providerTransport(fetcher, signal, async () => {});
      await revokeToken(provider, transport, endpoint!, issued, "refresh_token", signal);
    })().catch(() => undefined);
  }

  const accountFresh = (authority: Authority) => {
    const checkedAt = authority.accountCheckedAt;
    if (!Number.isSafeInteger(checkedAt)) return false;
    const elapsed = now() - checkedAt!;
    return checkedAt! >= 0 && elapsed >= 0 && elapsed < 86_400_000;
  };
  async function checkAccount(
    original: LocatedAuthority,
    provider: ProviderDefinition,
    caller: AbortSignal,
  ): Promise<LocatedAuthority & { readonly issuance?: Issuance }> {
    if (accountFresh(original.value)) return original;
    const identity = identitySignal(original.value);
    const key = JSON.stringify([
      original.value.id,
      original.value.epoch,
      providerPolicy(provider).fingerprint,
    ]);
    let operation = accountChecks.get(key);
    if (!operation) {
      const signal = composed(identity);
      const current = () =>
        requireIdentity(original.value, signal, provider, undefined, provider.identityScopes);
      const pending = stored<AccountCheckResult>(
        () =>
          store.withLock(
            `grant:${original.value.id}:${original.value.epoch}`,
            async () => {
              const latest = await current();
              if (accountFresh(latest.value)) return { kind: "active" as const, authority: latest };
              if (!latest.value.refreshToken || latest.value.refreshing !== undefined)
                throw interaction(provider, undefined, provider.identityScopes);
              const transport = providerTransport(fetcher, signal, async () => {
                await current();
              });
              // Not cached: an outage must fail here, before the refresh is marked as started.
              const metadata = await waitFor(
                providerMetadata(
                  provider,
                  transport,
                  async () => {
                    await current();
                  },
                  signal,
                ),
                signal,
              );
              // Fails before anything is sent, so it must not spend the refresh token.
              const authentication = await confidentialAuthentication(provider, now(), signal);
              const attempt = randomString();
              await stored(
                () =>
                  store.withLock(
                    `authority:${latest.value.id}`,
                    async () => {
                      const before = await current();
                      if (
                        before.value.refreshing !== undefined ||
                        before.value.refreshToken !== latest.value.refreshToken
                      )
                        throw interaction(provider, undefined, provider.identityScopes);
                      await commitAuthority(
                        before,
                        { ...before.value, refreshing: attempt },
                        signal,
                      );
                    },
                    { signal },
                  ),
                signal,
              );
              const exchangeStart = now();
              let tokens: Awaited<ReturnType<typeof exchangeProviderTokens>>;
              try {
                tokens = await exchangeRefreshToken(
                  provider,
                  metadata.token_endpoint,
                  new URLSearchParams({
                    grant_type: "refresh_token",
                    refresh_token: latest.value.refreshToken,
                  }),
                  provider.identityScopes,
                  authentication,
                  signal,
                  async () => {
                    await current();
                  },
                );
              } catch (error) {
                if (!(error instanceof InteractionRequiredError) || error.reason !== "login")
                  throw error;
                // Return a terminal value through EVERY stored boundary before aborting the local
                // identity. Cleanup must not turn the verified provider failure into its own abort.
                return stored<AccountCheckResult>(
                  () =>
                    store.withLock(
                      `authority:${latest.value.id}`,
                      async () => {
                        const before = await current();
                        if (before.value.refreshing !== attempt)
                          throw interaction(provider, undefined, provider.identityScopes);
                        const retired = await stored(
                          () =>
                            store.compareAndSwap(
                              before.value.id,
                              before.record.revision,
                              {
                                revision: before.record.revision + 1,
                                expiresAt: before.record.expiresAt,
                                retired: true,
                                value: null,
                              },
                              { signal },
                            ),
                          signal,
                        );
                        if (!retired)
                          throw interaction(provider, undefined, provider.identityScopes);
                        return { kind: "retired" as const, authority: before.value };
                      },
                      { signal },
                    ),
                  signal,
                );
              }
              try {
                await current();
                try {
                  await waitFor(
                    validateProviderIdentity(
                      provider,
                      tokens.idToken,
                      latest.value.nonce!,
                      metadata.jwks_uri,
                      transport,
                      now,
                      latest.value.principal!.subject!,
                      signal,
                      clockSkew,
                    ),
                    signal,
                  );
                } catch (error) {
                  checkCancellation(signal);
                  if (error instanceof ProviderSessionError && error.code === "invalid-callback")
                    throw new ProviderSessionError("provider-unavailable");
                  throw error;
                }
                await current();
                return await stored<AccountCheckResult>(
                  () =>
                    store.withLock(
                      `authority:${latest.value.id}`,
                      async () => {
                        const before = await current();
                        if (before.value.refreshing !== attempt)
                          throw interaction(provider, undefined, provider.identityScopes);
                        const committed = await commitAuthority(
                          before,
                          {
                            ...before.value,
                            refreshing: undefined,
                            accountCheckedAt: exchangeStart,
                            refreshToken: tokens.refreshToken ?? before.value.refreshToken,
                          },
                          signal,
                        );
                        return { kind: "active" as const, authority: committed.authority };
                      },
                      { signal },
                    ),
                  signal,
                );
              } catch (error) {
                revokeAbandoned(
                  provider,
                  latest.value.id,
                  latest.value.refreshToken,
                  tokens.refreshToken,
                  metadata.revocation_endpoint,
                );
                throw error;
              }
            },
            { signal },
          ),
        signal,
      );
      operation = pending.then((result) => {
        if (result.kind === "retired") retireLocal(result.authority);
        return result;
      });
      accountChecks.set(key, operation);
      const completed = operation;
      void completed
        .finally(() => {
          if (accountChecks.get(key) === completed) accountChecks.delete(key);
        })
        .catch(() => undefined);
    }
    let result: AccountCheckResult;
    try {
      result = await waitFor(operation, caller);
    } catch (error) {
      checkCancellation(caller);
      throw error;
    }
    checkCancellation(caller);
    live();
    if (result.kind === "retired") throw interaction(provider, undefined, provider.identityScopes);
    const successSignal = composed(caller, identity);
    const active = await requireIdentity(
      result.authority.value,
      successSignal,
      provider,
      undefined,
      provider.identityScopes,
    );
    const issuance = await sessionIssuance(active.value, active.record.revision, successSignal);
    await requireIdentity(
      active.value,
      successSignal,
      provider,
      undefined,
      provider.identityScopes,
    );
    return { ...active, issuance };
  }

  const engine: ProviderSession = {
    async resolve(request, resolveOptions) {
      live();
      const signal = composed(request.signal, resolveOptions?.signal);
      let located = await requestAuthority(request, signal);
      if (!located?.value.principal) return anonymous;
      const provider = currentProvider(located.value.provider!);
      if (provider.capabilities.renewal === "account-check") {
        const checked = await checkAccount(located, provider, signal);
        if (checked.issuance !== undefined) stage(request, checked.issuance);
        located = checked;
      }
      const value = located.value;
      const principal = value.principal!;
      return Object.freeze({
        authenticated: true,
        principal: Object.freeze({ ...principal }),
        session: Object.freeze({
          id: value.id,
          subject: principal.subject!,
          expiresAt: value.expiresAt,
        }),
        tenant: null,
        scopes: Object.freeze([...value.identityScopes]),
      });
    },
    async login(request, loginOptions) {
      live();
      const provider = currentProvider(loginOptions?.provider);
      const signal = composed(request.signal);
      const returnTo = localPath(loginOptions.returnTo, origin);
      const scopes = requestedScopes(provider, loginOptions.resource, loginOptions.scopes);
      if (loginOptions.resource !== undefined && !provider.capabilities.incrementalConsent)
        throw configurationError();
      const existing = await requestAuthority(request, signal);
      const id = existing?.value.id ?? randomString();
      const result = await stored(
        () =>
          store.withLock(
            `authority:${id}`,
            async () => {
              const previous = existing ? await loadAuthority(id, signal) : null;
              if (existing && (!previous || previous.value.epoch !== existing.value.epoch))
                throw new ProviderSessionError("invalid-transaction");
              const time = now();
              const authority: Authority = previous
                ? {
                    ...previous.value,
                    generation: previous.value.generation + 1,
                    expiresAt: previous.value.principal
                      ? previous.value.expiresAt
                      : time + transactionTtl * 1000,
                    pending: [],
                  }
                : {
                    kind: "authority",
                    id,
                    epoch: randomString(),
                    generation: 0,
                    expiresAt: time + transactionTtl * 1000,
                    identityScopes: [],
                    grants: [],
                    pending: [],
                  };
              for (const pending of previous?.value.pending ?? []) {
                const item = await record(pending, signal);
                if (item && !item.retired) await consume(pending, item, signal);
                transactions.get(pending)?.abort();
              }
              const transaction: Transaction = {
                kind: "transaction",
                id: randomString(),
                authorityId: id,
                epoch: authority.epoch,
                generation: authority.generation,
                provider: provider.id,
                fingerprint: providerPolicy(provider).fingerprint,
                state: randomString(),
                nonce: randomString(),
                verifier: randomString(),
                createdAt: time,
                expiresAt: time + transactionTtl * 1000,
                returnTo,
                resource: loginOptions.resource,
                scopes,
              };
              const value = await waitFor(sealer.seal("transaction", transaction), signal);
              if (
                !(await stored(
                  () =>
                    store.compareAndSwap(
                      transaction.id,
                      null,
                      {
                        revision: 0,
                        expiresAt: transaction.expiresAt + 300_000,
                        retired: false,
                        value,
                      },
                      { signal },
                    ),
                  signal,
                ))
              )
                throw new ProviderSessionError("invalid-transaction");
              const committed = await commitAuthority(
                previous,
                { ...authority, pending: [transaction.id], pendingUntil: transaction.expiresAt },
                signal,
              );
              const forceConsent =
                providerPolicy(provider).tokenScopePolicy === "google" &&
                previous?.value.provider === provider.id &&
                previous.value.fingerprint === providerPolicy(provider).fingerprint &&
                previous.value.principal !== undefined &&
                (!previous.value.refreshToken || previous.value.refreshing !== undefined);
              return { ...committed, transaction, forceConsent };
            },
            { signal },
          ),
        signal,
      );
      const current = async () => {
        await currentTransaction(result.transaction, signal);
      };
      const transport = providerTransport(fetcher, signal, current);
      const metadata = await waitFor(
        providerMetadata(provider, transport, current, signal, discovery),
        signal,
      );
      await current();
      const authorization = new URL(metadata.authorization_endpoint);
      const protocol: Record<string, string> = {
        response_type: "code",
        client_id: provider.clientId,
        redirect_uri: `${origin}/auth/callback/${provider.id}`,
        state: result.transaction.state,
        nonce: result.transaction.nonce,
        code_challenge: await codeChallenge(result.transaction.verifier),
        code_challenge_method: "S256",
        scope: [...new Set([...provider.identityScopes, ...scopes])].sort().join(" "),
      };
      for (const [name, value] of Object.entries({ ...provider.authorizationParams, ...protocol }))
        authorization.searchParams.set(name, value);
      if (result.forceConsent) authorization.searchParams.set("prompt", "consent");
      if (provider.responseMode === "form_post")
        authorization.searchParams.set("response_mode", "form_post");
      const resourceParameter = providerPolicy(provider).authorizationResourceParameter;
      if (loginOptions.resource !== undefined && resourceParameter !== null)
        authorization.searchParams.set(resourceParameter, loginOptions.resource);
      const correlation = await waitFor(
        sealer.seal(transactionCookie(provider.id), {
          id: result.transaction.id,
          authorityId: id,
          epoch: result.transaction.epoch,
          generation: result.transaction.generation,
          provider: provider.id,
        }),
        signal,
      );
      await current();
      stage(request, result.issuance);
      stage(request, {
        name: transactionCookie(provider.id),
        line: cookieLine(
          transactionCookie(provider.id),
          correlation,
          transactionTtl,
          provider.responseMode === "form_post" ? "None" : "Lax",
        ),
        id,
        epoch: result.transaction.epoch,
        revision: result.authority.record.revision,
        generation: result.transaction.generation,
        expiresAt: result.transaction.expiresAt,
      });
      return new Response(null, {
        status: 303,
        headers: { location: authorization.href, "cache-control": "no-store" },
      });
    },
    async callback(request, callbackOptions) {
      live();
      const provider = currentProvider(callbackOptions?.provider);
      clearTransaction(request, provider);
      const baseSignal = composed(request.signal);
      // Malformed transaction cleanup can still retain a known browser owner.
      // Valid transaction correlation also works when form_post omits this Lax cookie.
      const browserOwner = await waitFor(
        sealer.open<{ id: string; epoch: string; generation: number }>(
          sessionCookie,
          readCookie(request.headers.get("cookie"), sessionCookie),
        ),
        baseSignal,
      );
      if (
        browserOwner &&
        typeof browserOwner.id === "string" &&
        typeof browserOwner.epoch === "string" &&
        Number.isSafeInteger(browserOwner.generation)
      )
        clearTransaction(request, provider, {
          id: browserOwner.id,
          epoch: browserOwner.epoch,
          generation: browserOwner.generation,
        });
      const correlation = await waitFor(
        sealer.open<{
          id: string;
          authorityId: string;
          epoch: string;
          generation: number;
          provider: string;
        }>(
          transactionCookie(provider.id),
          readCookie(request.headers.get("cookie"), transactionCookie(provider.id)),
        ),
        baseSignal,
      );
      if (
        !correlation ||
        correlation.provider !== provider.id ||
        typeof correlation.id !== "string"
      )
        throw new ProviderSessionError("invalid-transaction");
      clearTransaction(request, provider, {
        id: correlation.authorityId,
        epoch: correlation.epoch,
        generation: correlation.generation,
      });
      const item = await record(correlation.id, baseSignal);
      if (!item || item.retired || item.expiresAt <= now())
        throw new ProviderSessionError("invalid-transaction");
      const transaction = await waitFor(
        sealer.open<Transaction>("transaction", item.value),
        baseSignal,
      );
      if (
        !transaction ||
        transaction.kind !== "transaction" ||
        transaction.id !== correlation.id ||
        transaction.provider !== provider.id ||
        transaction.authorityId !== correlation.authorityId ||
        transaction.epoch !== correlation.epoch ||
        transaction.generation !== correlation.generation ||
        transaction.fingerprint !== providerPolicy(provider).fingerprint
      )
        throw new ProviderSessionError("invalid-transaction");
      if (!(await consume(transaction.id, item, baseSignal)))
        throw new ProviderSessionError("invalid-transaction");
      const original = await currentTransaction(transaction, baseSignal);
      const controller = new AbortController();
      transactions.set(transaction.id, controller);
      const identity = identitySignal(original.value);
      const signal = composed(request.signal, identity, controller.signal);
      try {
        const current = async () => {
          await currentTransaction(transaction, signal);
        };
        const fields = await callbackFields(request, provider, signal);
        if (
          fields.get("state") !== transaction.state ||
          fields.has("error") ||
          !fields.get("code") ||
          fields.get("code")!.length > 8192 ||
          (fields.has("iss") && fields.get("iss") !== provider.issuer)
        )
          throw new ProviderSessionError("invalid-callback");
        const profileHint = providerPolicy(provider).profileHint?.(fields.get("user"));
        const transport = providerTransport(fetcher, signal, current);
        const metadata = await waitFor(
          providerMetadata(provider, transport, current, signal, discovery),
          signal,
        );
        await current();
        const exchangeStart = now();
        const body = new URLSearchParams({
          grant_type: "authorization_code",
          code: fields.get("code")!,
          redirect_uri: `${origin}/auth/callback/${provider.id}`,
          code_verifier: transaction.verifier,
        });
        const resourceParameter = providerPolicy(provider).authorizationResourceParameter;
        if (transaction.resource !== undefined && resourceParameter !== null)
          body.set(resourceParameter, transaction.resource);
        const tokens = await exchangeProviderTokens(
          provider,
          transport,
          metadata.token_endpoint,
          body,
          [...new Set([...provider.identityScopes, ...transaction.scopes])],
          await confidentialAuthentication(provider, exchangeStart, signal),
          signal,
          transaction.resource,
        );
        await current();
        const identityResult = await waitFor(
          validateProviderIdentity(
            provider,
            tokens.idToken,
            transaction.nonce,
            metadata.jwks_uri,
            transport,
            now,
            undefined,
            signal,
            clockSkew,
          ),
          signal,
        );
        const principal = identityResult.principal;
        await current();
        if (onSignIn) {
          try {
            await waitFor(
              Promise.resolve(
                onSignIn({
                  provider: provider.id,
                  principal: identityResult.signInPrincipal ?? principal,
                  signal,
                  ...(profileHint === undefined ? {} : { profileHint }),
                }),
              ),
              signal,
            );
          } catch (error) {
            checkCancellation(signal);
            if (error instanceof ProviderSessionError) throw error;
            throw configurationError();
          }
          await current();
        }
        const result = await stored(
          () =>
            store.withLock(
              `authority:${transaction.authorityId}`,
              async () => {
                const previous = await currentTransaction(transaction, signal);
                const sameAccount =
                  previous.value.provider === provider.id &&
                  previous.value.principal?.id === principal.id;
                const grant: Grant = {
                  resource: transaction.resource,
                  scopes: transaction.scopes,
                  accessToken: tokens.accessToken,
                  expiresAt: exchangeStart + tokens.expiresIn * 1000,
                };
                const grants = sameAccount
                  ? previous.value.grants.filter(
                      (entry) =>
                        entry.resource !== grant.resource ||
                        JSON.stringify(entry.scopes) !== JSON.stringify(grant.scopes),
                    )
                  : [];
                const value: Authority = {
                  kind: "authority",
                  id: transaction.authorityId,
                  epoch: randomString(),
                  generation: transaction.generation + 1,
                  provider: provider.id,
                  fingerprint: providerPolicy(provider).fingerprint,
                  principal,
                  nonce: transaction.nonce,
                  ...(provider.capabilities.renewal === "account-check"
                    ? { accountCheckedAt: exchangeStart }
                    : {}),
                  expiresAt: sameAccount ? previous.value.expiresAt : exchangeStart + maxAge * 1000,
                  refreshToken:
                    tokens.refreshToken ??
                    (sameAccount && previous.value.refreshing === undefined
                      ? previous.value.refreshToken
                      : undefined),
                  identityScopes:
                    providerPolicy(provider).tokenScopePolicy === "microsoft" ||
                    providerPolicy(provider).tokenScopePolicy === "google" ||
                    providerPolicy(provider).tokenScopePolicy === "apple"
                      ? [...new Set(["openid", ...tokens.scopes])].sort()
                      : tokens.scopes.filter(
                          (scope) =>
                            scope !== "offline_access" && provider.identityScopes.includes(scope),
                        ),
                  grants: [...grants, grant],
                  pending: [],
                };
                const committed = await commitAuthority(previous, value, signal);
                return { ...committed, previous: previous.value };
              },
              { signal },
            ),
          signal,
        );
        retireLocal(result.previous);
        stage(request, result.issuance);
        clearTransaction(request, provider, {
          id: result.authority.value.id,
          epoch: result.authority.value.epoch,
          generation: result.authority.value.generation,
          revision: result.authority.record.revision,
        });
        return new Response(null, {
          status: 303,
          headers: {
            location: new URL(transaction.returnTo, origin).href,
            "cache-control": "no-store",
          },
        });
      } catch (error) {
        // Explicit cancellation wins even when expiry aborted the composed signal first.
        checkCancellation(baseSignal);
        checkCancellation(controller.signal);
        if (identity.reason === identityExpired)
          throw new ProviderSessionError("invalid-transaction");
        throw error;
      } finally {
        if (transactions.get(transaction.id) === controller) transactions.delete(transaction.id);
      }
    },
    async token(request, providerId, tokenOptions) {
      live();
      const provider = currentProvider(providerId);
      if (!tokenOptions || !Array.isArray(tokenOptions.scopes)) throw configurationError();
      const resource =
        tokenOptions?.resource ??
        (provider.capabilities.resources.length === 1
          ? provider.capabilities.resources[0]!.resource
          : undefined);
      if (resource === undefined) throw configurationError();
      const scopes = requestedScopes(provider, resource, tokenOptions.scopes);
      const caller = composed(request.signal, tokenOptions.signal);
      const original = await requestAuthority(request, caller);
      if (!original?.value.principal || original.value.provider !== provider.id)
        throw interaction(provider, resource, scopes);
      const active = await requireIdentity(original.value, caller, provider, resource, scopes);
      const existing = grantFor(active.value, resource, scopes);
      if (usable(existing))
        return deliverToken(
          request,
          active,
          provider,
          resource,
          scopes,
          existing!.accessToken,
          existing!.expiresAt,
          caller,
        );
      if (!existing) throw interaction(provider, resource, scopes, "consent");
      if (provider.capabilities.renewal !== "refresh" || !active.value.refreshToken)
        throw interaction(provider, resource, scopes);
      const key = JSON.stringify([
        active.value.id,
        active.value.epoch,
        providerPolicy(provider).fingerprint,
        resource,
        scopes,
      ]);
      let operation = renewals.get(key);
      if (!operation) {
        const signal = composed(identitySignal(active.value));
        operation = stored(
          () =>
            store.withLock(
              `grant:${active.value.id}:${active.value.epoch}`,
              async () => {
                const latest = await requireIdentity(
                  active.value,
                  signal,
                  provider,
                  resource,
                  scopes,
                );
                const cached = grantFor(latest.value, resource, scopes);
                if (usable(cached))
                  return {
                    authority: latest,
                    token: cached!.accessToken,
                    expiresAt: cached!.expiresAt,
                  };
                if (!latest.value.refreshToken || latest.value.refreshing !== undefined)
                  throw interaction(provider, resource, scopes);
                const current = async () => {
                  await requireIdentity(active.value, signal, provider, resource, scopes);
                };
                const transport = providerTransport(fetcher, signal, current);
                const metadata = await waitFor(
                  // Not cached: an outage must fail here, before the refresh is marked as started.
                  providerMetadata(provider, transport, current, signal),
                  signal,
                );
                await current();
                // Fails before anything is sent, so it must not spend the refresh token.
                const authentication = await confidentialAuthentication(provider, now(), signal);
                await current();
                // Persist uncertainty before sending a single-use refresh grant. A failed/closed
                // worker must never let another request retry that possibly consumed token.
                const attempt = randomString();
                await stored(
                  () =>
                    store.withLock(
                      `authority:${active.value.id}`,
                      async () => {
                        const beforeExchange = await requireIdentity(
                          active.value,
                          signal,
                          provider,
                          resource,
                          scopes,
                        );
                        if (
                          beforeExchange.value.refreshing !== undefined ||
                          beforeExchange.value.refreshToken !== latest.value.refreshToken
                        )
                          throw interaction(provider, resource, scopes);
                        await commitAuthority(
                          beforeExchange,
                          { ...beforeExchange.value, refreshing: attempt },
                          signal,
                        );
                      },
                      { signal },
                    ),
                  signal,
                );
                const exchangeStart = now();
                const body = new URLSearchParams({
                  grant_type: "refresh_token",
                  refresh_token: latest.value.refreshToken,
                  scope: scopes.join(" "),
                });
                const resourceParameter = providerPolicy(provider).authorizationResourceParameter;
                if (resourceParameter !== null) body.set(resourceParameter, resource);
                const tokens = await exchangeRefreshToken(
                  provider,
                  metadata.token_endpoint,
                  body,
                  scopes,
                  authentication,
                  signal,
                  current,
                  resource,
                );
                try {
                  await current();
                  if (tokens.idToken !== undefined) {
                    await waitFor(
                      validateProviderIdentity(
                        provider,
                        tokens.idToken,
                        latest.value.nonce!,
                        metadata.jwks_uri,
                        transport,
                        now,
                        latest.value.principal!.subject!,
                        signal,
                        clockSkew,
                      ),
                      signal,
                    );
                    await current();
                  }
                  const expiresAt = exchangeStart + tokens.expiresIn * 1000;
                  return await stored(
                    () =>
                      store.withLock(
                        `authority:${active.value.id}`,
                        async () => {
                          const beforeCommit = await requireIdentity(
                            active.value,
                            signal,
                            provider,
                            resource,
                            scopes,
                          );
                          if (beforeCommit.value.refreshing !== attempt)
                            throw interaction(provider, resource, scopes);
                          const currentGrant = grantFor(beforeCommit.value, resource, scopes);
                          const refreshed: Authority = {
                            ...beforeCommit.value,
                            refreshing: undefined,
                            refreshToken: tokens.refreshToken ?? beforeCommit.value.refreshToken,
                            grants: beforeCommit.value.grants
                              .filter((grant) => grant !== currentGrant)
                              .concat({
                                resource,
                                scopes,
                                accessToken: tokens.accessToken,
                                expiresAt,
                              }),
                          };
                          const committed = await commitAuthority(
                            beforeCommit,
                            refreshed,
                            signal,
                            expiresAt,
                          );
                          return {
                            authority: committed.authority,
                            token: tokens.accessToken,
                            expiresAt,
                          };
                        },
                        { signal },
                      ),
                    signal,
                  );
                } catch (error) {
                  revokeAbandoned(
                    provider,
                    active.value.id,
                    latest.value.refreshToken,
                    tokens.refreshToken,
                    metadata.revocation_endpoint,
                  );
                  throw error;
                }
              },
              { signal },
            ),
          signal,
        );
        renewals.set(key, operation);
        const completed = operation;
        void completed
          .finally(() => {
            if (renewals.get(key) === completed) renewals.delete(key);
          })
          .catch(() => undefined);
      }
      const result = await waitFor(operation, caller);
      const delivery = composed(caller, identitySignal(result.authority.value));
      const beforeIssuance = await requireIdentity(
        result.authority.value,
        delivery,
        provider,
        resource,
        scopes,
      );
      const beforeGrant = grantFor(beforeIssuance.value, resource, scopes);
      if (beforeGrant?.accessToken !== result.token || beforeGrant.expiresAt !== result.expiresAt)
        throw interaction(provider, resource, scopes);
      const issuance = await sessionIssuance(
        beforeIssuance.value,
        beforeIssuance.record.revision,
        delivery,
      );
      const afterIssuance = await requireIdentity(
        beforeIssuance.value,
        delivery,
        provider,
        resource,
        scopes,
      );
      return deliverToken(
        request,
        afterIssuance,
        provider,
        resource,
        scopes,
        result.token,
        result.expiresAt,
        delivery,
        issuance,
      );
    },
    async logout(request, logoutOptions = {}) {
      live();
      const signal = composed(request.signal);
      if (!logoutOptions || typeof logoutOptions !== "object") throw configurationError();
      if (
        (logoutOptions.providerLogout !== undefined &&
          typeof logoutOptions.providerLogout !== "boolean") ||
        (logoutOptions.revoke !== undefined && typeof logoutOptions.revoke !== "boolean")
      )
        throw configurationError();
      const original = await requestAuthority(request, signal);
      const provider =
        logoutOptions.provider === undefined
          ? original?.value.provider === undefined
            ? undefined
            : currentProvider(original.value.provider)
          : currentProvider(logoutOptions.provider);
      // With no session and no provider named there is nothing to check the options against:
      // a second logout with the same cookie must not fail.
      const unsupported = (capability: "providerLogout" | "revocation") =>
        provider ? !provider.capabilities[capability] : original !== null;
      if (
        (original &&
          logoutOptions.provider !== undefined &&
          original.value.provider !== logoutOptions.provider) ||
        (logoutOptions.providerLogout && unsupported("providerLogout")) ||
        (logoutOptions.revoke && unsupported("revocation"))
      )
        throw configurationError();
      const returnTo = localPath(logoutOptions.returnTo ?? "/", origin);
      if (!logoutPaths.has(returnTo)) throw configurationError();
      const retired = original
        ? await stored(
            () =>
              store.withLock(
                `authority:${original.value.id}`,
                async () => {
                  const clearCookies = (revision: number) => {
                    const owner = { id: original.value.id, revision, retired: true };
                    stage(request, {
                      ...owner,
                      name: sessionCookie,
                      line: cookieLine(sessionCookie, "", 0),
                    });
                    for (const configured of providers.values())
                      clearTransaction(request, configured, owner);
                  };
                  const current = await loadAuthority(original.value.id, signal);
                  if (!current) {
                    // Another logout ended the session since this one read it.
                    const ended = await record(original.value.id, signal);
                    if (!ended?.retired) return null;
                    clearCookies(ended.revision);
                    const revoking = ended.value === retiredForRevocation;
                    return { authority: original.value, revoking };
                  }
                  if (current.value.epoch !== original.value.epoch) return null;
                  const reason = logoutOptions.revoke ? retiredForRevocation : null;
                  if (!(await consume(current.value.id, current.record, signal, reason)))
                    throw new ProviderSessionError("invalid-transaction");
                  clearCookies(current.record.revision + 1);
                  retireLocal(
                    current.value,
                    logoutOptions.revoke ? signedOutForRevocation : undefined,
                  );
                  for (const id of current.value.pending) {
                    const item = await record(id, signal);
                    if (item && !item.retired) await consume(id, item, signal);
                    transactions.get(id)?.abort();
                  }
                  return { authority: current.value, revoking: false };
                },
                { signal },
              ),
            signal,
          )
        : null;
      if (original && !retired) throw new ProviderSessionError("invalid-transaction");
      if (!original) {
        stage(request, { name: sessionCookie, line: cookieLine(sessionCookie, "", 0) });
        for (const configured of providers.values()) clearTransaction(request, configured);
      }
      if (provider && (logoutOptions.revoke || logoutOptions.providerLogout)) {
        const transport = providerTransport(fetcher, signal, async () => {
          live();
          checkCancellation(signal);
        });
        const metadata = await waitFor(
          providerMetadata(provider, transport, undefined, signal, discovery),
          signal,
        );
        // A logout that got there first and asked for revocation revokes them itself.
        if (logoutOptions.revoke && retired && !retired.revoking) {
          const { refreshToken, grants } = retired.authority;
          const selected = refreshToken
            ? [refreshToken]
            : [...new Set(grants.map((grant) => grant.accessToken))];
          for (const token of selected)
            await revokeToken(
              provider,
              transport,
              metadata.revocation_endpoint!,
              token,
              refreshToken ? "refresh_token" : "access_token",
              signal,
            );
        }
        if (logoutOptions.providerLogout) {
          const destination = new URL(metadata.end_session_endpoint!);
          destination.searchParams.set("client_id", provider.clientId);
          destination.searchParams.set("post_logout_redirect_uri", new URL(returnTo, origin).href);
          return new Response(null, {
            status: 303,
            headers: { location: destination.href, "cache-control": "no-store" },
          });
        }
      }
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    },
    async finalize(request, response) {
      live();
      const pending = requests.get(request);
      if (!pending) return response;
      const signal = composed(request.signal);
      checkCancellation(signal);
      const issuances = [...pending.pending.values()];
      const owners = [
        ...new Set(
          issuances.flatMap((issuance) => (issuance.id === undefined ? [] : [issuance.id])),
        ),
      ];
      // Decrypt first, then take one final record view for every staged cookie.
      // No asynchronous work may split attaching session/transaction issuance.
      const current = owners.length === 1 ? await loadAuthority(owners[0]!, signal) : null;
      const finalRecord = owners.length === 1 ? await record(owners[0]!, signal) : null;
      const headers = new Headers(response.headers);
      const applicationCookies = headers
        .getSetCookie()
        .filter((line) => !pending.ownedLines.has(line));
      headers.delete("set-cookie");
      for (const line of applicationCookies) headers.append("set-cookie", line);
      for (const issuance of issuances) {
        if (issuance.id !== undefined) {
          if (issuance.retired) {
            if (
              !finalRecord?.retired ||
              finalRecord.revision !== issuance.revision ||
              finalRecord.expiresAt <= now()
            )
              continue;
          } else if (
            !current ||
            !finalRecord ||
            finalRecord.retired ||
            finalRecord.expiresAt <= now() ||
            current.value.expiresAt <= now() ||
            finalRecord.revision !== current.record.revision ||
            current.value.id !== issuance.id ||
            current.value.epoch !== issuance.epoch ||
            (issuance.revision !== undefined && current.record.revision !== issuance.revision) ||
            (issuance.generation !== undefined && current.value.generation !== issuance.generation)
          )
            continue;
        }
        if (issuance.expiresAt !== undefined && issuance.expiresAt <= now()) continue;
        checkCancellation(signal);
        const line =
          issuance.expiresAt === undefined
            ? issuance.line
            : issuance.line.replace(
                /; Max-Age=\d+$/u,
                `; Max-Age=${Math.max(0, Math.floor((issuance.expiresAt - now()) / 1000))}`,
              );
        pending.ownedLines.add(line);
        headers.append("set-cookie", line);
      }
      live();
      headers.set("cache-control", "no-store");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      lifetime.abort();
      for (const owner of identities.values()) owner.controller.abort();
      for (const controller of transactions.values()) controller.abort();
      identities.clear();
      transactions.clear();
      renewals.clear();
      accountChecks.clear();
    },
  };
  return Object.freeze(engine);
}
