import assert from "node:assert/strict";
import test from "node:test";
import { readContract, withSchemas } from "./scripts/generate-openapi";
import { applicationRoutes } from "./scripts/application-routes";

test("openapi.json: its schemas are the ones of Zod (if this fails, npm run contracts:generate)", () => {
  const contract = readContract();
  assert.deepEqual(contract.components.schemas, JSON.parse(JSON.stringify(withSchemas(contract).components.schemas)));
});

test("openapi.json: every operation is a route of the application, and every reference has its schema", async () => {
  const contract = readContract(), { routes } = await applicationRoutes();
  // The names of the parameters of the contract are not always the ones of Express.
  const shape = (route: string) => route.replace(/:[^/]+|\{[^/]+\}/g, ":");
  const served = new Set(routes.map(shape));
  const written = Object.entries(contract.paths).flatMap(([path, operations]) => Object.keys(operations).map(method => `${method.toUpperCase()} ${path.replace(/^\/api/, "")}`));
  assert.ok(written.length > 150 && served.size > written.length);
  assert.deepEqual(written.filter(route => !served.has(shape(route))), []);
  const names = [...JSON.stringify(contract).matchAll(/#\/components\/schemas\/(\w+)/g)].map(match => match[1]!);
  assert.deepEqual([...new Set(names)].filter(name => !(name in contract.components.schemas)), []);
});
