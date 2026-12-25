import { createRequire } from "node:module";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the inside of the routers of Express.
type Any = any;

/** Every route of the application, as «GET /customers/:id», taken from the application and not from a list. */
export async function applicationRoutes() {
  // Express 5 does not tell where a router was mounted: it is written down while the application mounts them.
  const Router = createRequire(createRequire(__filename).resolve("express"))("router") as Any, mounts = new WeakMap<object, [string, Any][]>(), use = Router.prototype.use;
  Router.prototype.use = function (this: Any, first: Any, ...rest: Any[]) {
    const at = typeof first === "string" ? first : "";
    for (const handler of [first, ...rest].flat()) if (typeof handler === "function" && handler.stack) mounts.set(this, [...(mounts.get(this) ?? []), [at, handler]]);
    return use.call(this, first, ...rest);
  };
  const loaded = (await import("../app.js") as Any).default, app = loaded.default ?? loaded;
  Router.prototype.use = use;
  const out: string[] = [];
  const walk = (router: Any, base: string) => {
    for (const layer of router.stack) if (layer.route) for (const method of Object.keys(layer.route.methods)) out.push(`${method.toUpperCase()} ${base}${layer.route.path === "/" ? "" : layer.route.path}`.replace(" /api", " "));
    for (const [at, child] of mounts.get(router) ?? []) walk(child, base + (at === "/" ? "" : at));
  };
  walk(app.router, "");
  return { app, routes: [...new Set(out)] };
}
