import type {
  ApiRoute,
  ApiRouteOptions,
  Handler,
  Middleware,
  Params,
  PathParams,
  RouteBuilder,
  Router,
  WebSocketHandler,
} from "../contracts";
import { routeMethods } from "./method";
import { parseRoutePath } from "./path";

function httpRoute<RouteParams extends Params>(
  method: string | readonly string[],
  path: string,
  handler: Handler<RouteParams>,
  options: ApiRouteOptions<RouteParams> = {},
): ApiRoute<RouteParams> {
  parseRoutePath(path);
  routeMethods(method);
  return { method, path, handler, ...options };
}

function websocketRoute<RouteParams extends Params>(
  path: string,
  upgrade: WebSocketHandler<RouteParams>,
  options: ApiRouteOptions<RouteParams> = {},
): ApiRoute<RouteParams> {
  parseRoutePath(path);
  return {
    method: "GET",
    path,
    handler: () => new Response(null, { status: 426 }),
    upgrade,
    ...options,
  };
}

function createBuilder(add: (route: ApiRoute) => void): RouteBuilder {
  const route = <const Path extends string>(
    method: string | readonly string[],
    path: Path,
    handler: Handler<PathParams<Path>>,
    options?: ApiRouteOptions<PathParams<Path>>,
  ) => {
    const value = httpRoute(method, path, handler, options);
    add(value as ApiRoute);
    return value;
  };
  return {
    route,
    get: (path, handler, options) => route("GET", path, handler, options),
    post: (path, handler, options) => route("POST", path, handler, options),
    put: (path, handler, options) => route("PUT", path, handler, options),
    patch: (path, handler, options) => route("PATCH", path, handler, options),
    delete: (path, handler, options) => route("DELETE", path, handler, options),
    options: (path, handler, options) => route("OPTIONS", path, handler, options),
    head: (path, handler, options) => route("HEAD", path, handler, options),
    trace: (path, handler, options) => route("TRACE", path, handler, options),
    connect: (path, handler, options) => route("CONNECT", path, handler, options),
    ws: (path, handler, options) => {
      const value = websocketRoute(path, handler, options);
      add(value as ApiRoute);
      return value;
    },
  };
}

/**
 * Creates an empty, mutable {@link Router} with chainable HTTP-method route builders
 * (`get`, `post`, `put`, `patch`, `delete`, `options`, `head`, `trace`, `connect`, `ws`) and a
 * `use` method for registering middleware.
 *
 * A Web `Request` cannot carry `TRACE` or `CONNECT`, so `@askrjs/node` never reaches a route
 * declared with `trace` or `connect`.
 *
 * @returns A new router instance.
 */
export function createRouter(): Router {
  const routes: ApiRoute[] = [];
  const middleware: Middleware[] = [];
  const builder = createBuilder((route) => routes.push(route));
  let router: Router;
  router = {
    routes,
    middleware,
    use: (...next) => {
      middleware.push(...next);
      return router;
    },
    route: (...args) => {
      builder.route(...args);
      return router;
    },
    get: (...args) => {
      builder.get(...args);
      return router;
    },
    post: (...args) => {
      builder.post(...args);
      return router;
    },
    put: (...args) => {
      builder.put(...args);
      return router;
    },
    patch: (...args) => {
      builder.patch(...args);
      return router;
    },
    delete: (...args) => {
      builder.delete(...args);
      return router;
    },
    options: (...args) => {
      builder.options(...args);
      return router;
    },
    head: (...args) => {
      builder.head(...args);
      return router;
    },
    trace: (...args) => {
      builder.trace(...args);
      return router;
    },
    connect: (...args) => {
      builder.connect(...args);
      return router;
    },
    ws: (...args) => {
      builder.ws(...args);
      return router;
    },
  };
  return router;
}
