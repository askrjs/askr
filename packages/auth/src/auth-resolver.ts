import { readCookie } from "./auth-cookie";
import type { AuthOptions, AuthResolver } from "./auth-types";
import type { JwtValidator } from "./jwt-types";
import type { AuthContext, AuthSession, Principal } from "./model";
import { JwtValidationError } from "./jwt-error";

const anonymous = <P extends Principal, S extends AuthSession>(): AuthContext<P, S> => ({
  authenticated: false,
  principal: null,
  session: null,
  tenant: null,
});
const usable = (session: AuthSession, now: number) =>
  session.revokedAt === undefined && (session.expiresAt === undefined || session.expiresAt > now);
async function validatedJwt<P extends Principal>(
  validator: JwtValidator<P>,
  token: string,
): Promise<P | null> {
  try {
    return await validator.validate(token);
  } catch (error) {
    if (error instanceof JwtValidationError) return null;
    throw error;
  }
}
// Scopes belong to the credential: a principal store must not widen them.
function credentialScopes({ scope }: Principal): { scopes?: string[] } {
  if (typeof scope === "string") return { scopes: scope.split(/\s+/).filter(Boolean) };
  if (Array.isArray(scope))
    return { scopes: scope.filter((value): value is string => typeof value === "string") };
  return {};
}

/** Create a request authentication resolver for bearer tokens, cookies, and sessions. @param options Authentication dependencies and policy. @returns Configured request resolver. */
export function createAuth<P extends Principal = Principal, S extends AuthSession = AuthSession>(
  options: AuthOptions<P, S> = {},
): AuthResolver<P, S> {
  const cookie = options.sessionCookie ?? "session";
  const clock = () => {
    const current = (options.clock ?? Date.now)();
    if (!Number.isFinite(current))
      throw new TypeError("Auth session clock must return finite Unix time in milliseconds.");
    return current;
  };
  return {
    async resolve(request, resolveOptions = {}) {
      const signal = resolveOptions.signal ?? request.signal;
      const context = anonymous<P, S>();
      if (options.tenant)
        context.tenant =
          typeof options.tenant === "string"
            ? options.tenant
            : await options.tenant(request, { signal });
      const authorization = request.headers.get("authorization");
      if (options.jwt && /^Bearer\s/iu.test(authorization ?? "")) {
        const token = authorization!.replace(/^Bearer\s+/iu, "").trim();
        if (!token) return context;
        const validated = await validatedJwt(options.jwt, token);
        if (validated) {
          const principal = options.principals
            ? await options.principals.get(validated.subject ?? validated.id, { request, signal })
            : validated;
          if (!principal) return context;
          return {
            authenticated: true,
            principal,
            session: null,
            tenant: context.tenant,
            ...credentialScopes(validated),
          };
        }
      }
      const jwtCookie =
        options.jwtCookie && readCookie(request.headers.get("cookie"), options.jwtCookie.name);
      if (options.jwtCookie && jwtCookie) {
        const validated = await validatedJwt(options.jwtCookie.validator, jwtCookie);
        if (validated) {
          const principal = options.principals
            ? await options.principals.get(validated.subject ?? validated.id, { request, signal })
            : validated;
          if (!principal) return context;
          return {
            authenticated: true,
            principal,
            session: null,
            tenant: context.tenant,
            ...credentialScopes(validated),
          };
        }
      }
      if (!options.sessions) return context;
      const id = readCookie(request.headers.get("cookie"), cookie);
      if (!id) return context;
      const session = await options.sessions.get(id, { request, signal });
      if (!session || !usable(session, clock())) return context;
      const principal = options.principals
        ? await options.principals.get(session.subject, { request, signal })
        : ({ id: session.subject, subject: session.subject } as P);
      return principal
        ? { authenticated: true, principal, session, tenant: context.tenant }
        : context;
    },
  };
}
