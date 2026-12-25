import assert from "node:assert/strict";
import { once } from "node:events";
import { Server } from "node:http";
import { Express } from "express";
import { after, before, test } from "node:test";

let server: Server;
let baseUrl: string;

before(async () => {
  process.env.JWT_SECRET = "test-only-integration-secret-with-32-bytes-minimum";
  process.env.SUPABASE_URL ||= "https://example.supabase.co";
  process.env.SUPABASE_SECRET_KEY ||= "integration-test-key";

  const { default: app } = await import("./app.js") as unknown as { default: Express };
  server = app.listen(0);
  await once(server, "listening");

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("unknown routes return the API 404 contract", async () => {
  const response = await fetch(`${baseUrl}/api/not-a-route`);

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, error: "ROUTE_NOT_FOUND" });
});

test("the routes of «Importar / Exportar Excel» ask for a session (I-11)", async () => {
  for (const path of ["", "/template", "/export", "/previous-sheet"]) assert.equal((await fetch(`${baseUrl}/api/inventory/imports${path}`)).status, 401);
});

test("administrative routes reject missing and invalid JWTs", async () => {
  for (const action of ["customer-preview", "customer-confirm"]) for (const authorization of [undefined, "Bearer invalid-token"]) {
    const response = await fetch(`${baseUrl}/api/orders/00000000-0000-4000-8000-000000000001/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json", ...(authorization ? { Authorization: authorization } : {}) }, body: "{}",
    });
    assert.equal(response.status, 401);
  }
  assert.equal((await fetch(`${baseUrl}/api/orders/00000000-0000-4000-8000-000000000001/customer-matches?phone=3000000000`)).status, 401);
  const missingToken = await fetch(`${baseUrl}/api/catalogs`);
  assert.equal(missingToken.status, 401);

  const invalidToken = await fetch(`${baseUrl}/api/catalogs`, {
    headers: { Authorization: "Bearer invalid-token" },
  });
  assert.equal(invalidToken.status, 401);
  for (const authorization of [undefined, "Bearer invalid-token"]) {
    const response = await fetch(`${baseUrl}/api/sales`, {
      headers: authorization ? { Authorization: authorization } : {},
    });
    assert.equal(response.status, 401);
  }
  for (const authorization of [undefined, "Bearer invalid-token"]) {
    const response = await fetch(`${baseUrl}/api/customers`, {
      headers: authorization ? { Authorization: authorization } : {},
    });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});

// C-8: the catalog of before (products, its categories, reviews, «Publicar en catálogo», featured products of the catalog) was retired.
const retired = [
  ["GET", "/api/products"], ["POST", "/api/products"], ["PUT", "/api/products/00000000-0000-4000-8000-000000000001"], ["GET", "/api/products/export"],
  ["POST", "/api/products/import/preview"], ["GET", "/api/categories"], ["POST", "/api/categories"], ["DELETE", "/api/product-images/00000000-0000-4000-8000-000000000001"],
  ["GET", "/api/reviews/pending"], ["PATCH", "/api/reviews/00000000-0000-4000-8000-000000000001"],
  ["GET", "/api/public/catalogs/00000000-0000-4000-8000-000000000001/products/forro/reviews"], ["POST", "/api/public/catalogs/00000000-0000-4000-8000-000000000001/products/forro/reviews"],
  ["GET", "/api/inventory/publications"], ["POST", "/api/inventory/publications"], ["PATCH", "/api/inventory/publications/00000000-0000-4000-8000-000000000001"],
  ["GET", "/api/catalogs/00000000-0000-4000-8000-000000000001/featured"], ["PUT", "/api/catalogs/00000000-0000-4000-8000-000000000001/featured"],
  // C-8b: the routes of the catalogs that the panel no longer called (it creates and deletes the store in Catálogo; the logo is of «Mi negocio»).
  ["POST", "/api/catalogs"], ["GET", "/api/catalogs/00000000-0000-4000-8000-000000000001"], ["POST", "/api/catalogs/00000000-0000-4000-8000-000000000001/logo"], ["DELETE", "/api/catalogs/00000000-0000-4000-8000-000000000001/logo"], ["POST", "/api/catalogs/00000000-0000-4000-8000-000000000001/archive"],
  ["POST", "/api/catalogs/00000000-0000-4000-8000-000000000001/reactivate"], ["GET", "/api/catalogs/00000000-0000-4000-8000-000000000001/order-count"], ["DELETE", "/api/catalogs/00000000-0000-4000-8000-000000000001"],
  // T-3: the batches and the export of the sheet of Inventario, and the API of compatibilities before I-10.
  ["GET", "/api/inventory/batches"], ["POST", "/api/inventory/batches"], ["POST", "/api/inventory/batches/00000000-0000-4000-8000-000000000001/apply"], ["GET", "/api/inventory/export"],
  ["GET", "/api/device-brands"], ["POST", "/api/device-brands"], ["GET", "/api/device-models"], ["POST", "/api/device-models"], ["POST", "/api/device-models/00000000-0000-4000-8000-000000000001/names"],
  ["GET", "/api/inventory/items/00000000-0000-4000-8000-000000000001/compatibilities"], ["POST", "/api/inventory/items/00000000-0000-4000-8000-000000000001/compatibilities"],
  ["GET", "/api/inventory/items/00000000-0000-4000-8000-000000000001/compatibility-events"],
] as const;

type Layer = { match(path: string): boolean; path: string; route?: { methods: Record<string, boolean> }; handle: { stack?: Layer[] } };
/** Whether a route of the application answers this method and path, without authenticating: it walks the routers as Express does. */
function routed(stack: Layer[], method: string, path: string): boolean {
  return stack.some(layer => {
    if (!layer.match(path)) return false;
    if (layer.route) return Boolean(layer.route.methods[method.toLowerCase()] || layer.route.methods._all);
    return Boolean(layer.handle.stack) && routed(layer.handle.stack!, method, path.slice(layer.path.length) || "/");
  });
}

test("retired routes of the old catalog have no handler; anonymous requests get the generic 404", async () => {
  const { default: app } = await import("./app.js") as unknown as { default: Express & { router: { stack: Layer[] } } };
  // What the panel and the store still call.
  for (const [method, path] of [["GET", "/api/catalogs"], ["PUT", "/api/catalogs/00000000-0000-4000-8000-000000000001"], ["GET", "/api/catalogs/00000000-0000-4000-8000-000000000001/deletion-preview"], ["POST", "/api/catalogs/00000000-0000-4000-8000-000000000001/delete-permanently"],
    ["GET", "/api/catalogs/00000000-0000-4000-8000-000000000001/banners"], ["GET", "/api/public/catalogs/00000000-0000-4000-8000-000000000001"],
    ["POST", "/api/inventory/items/00000000-0000-4000-8000-000000000001/images"], ["PUT", "/api/store/featured"]] as const) {
    assert.equal(routed(app.router.stack, method, path), true, `${method} ${path} is still served`);
  }
  for (const [method, path] of retired) {
    assert.equal(routed(app.router.stack, method, path), false, `${method} ${path} was retired`);
    // Routers that authenticate at their mount answer 401 before their 404; the rest, the same 404 as any unknown route.
    if (path.startsWith("/api/inventory/") || path.startsWith("/api/catalogs")) continue;
    const response = await fetch(`${baseUrl}${path}`, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" ? undefined : "{}" });
    assert.equal(response.status, 404, `${method} ${path}`);
    assert.deepEqual(await response.json(), { success: false, error: "ROUTE_NOT_FOUND" });
  }
});

test("malformed JSON receives a controlled client error", async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{",
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { success: false, error: "INVALID_REQUEST_BODY" });
});

test("JWT secrets shorter than 32 bytes are rejected", async () => {
  const { getJwtSecret } = await import("./utils/jwt.js");

  assert.throws(() => getJwtSecret("too-short"), /32 bytes/);
  assert.equal(getJwtSecret("a".repeat(32)), "a".repeat(32));
});
