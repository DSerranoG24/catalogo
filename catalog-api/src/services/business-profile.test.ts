import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express, { type NextFunction, type Response } from "express";
import { withBusiness, type BusinessData, type BusinessProfileRepository } from "../repositories/business-profile.repository";
import { InventoryV2Error } from "../repositories/inventory-v2.repository";
import { makeBusinessProfileRouter } from "../routes/business-profile.routes";
import { saveBusinessProfileSchema } from "../schemas/business-profile.schema";
import type { AuthenticatedRequest } from "../types/auth.types";
import { normalizeWhatsappPhone } from "./whatsapp-phone";

const business: BusinessData = {
  name: "Mi negocio", country: "CO", saved: true, version: 3, description: null, logoUrl: "owner/business/logo.png", whatsappPhone: "+573001234567", whatsappMessage: null, phone: null, email: "privado@example.invalid",
  address: null, businessHours: null, mapUrl: null, instagramUrl: null, facebookUrl: null, tiktokUrl: null, nit: "900.1", quotationTerms: "Condiciones",
};
const op = () => ({ operationId: randomUUID() });
const form = { businessName: " Mi negocio ", description: "", whatsappPhone: "300 123 4567", whatsappMessage: " ", phone: "", email: "", address: "", businessHours: "", mapUrl: "", instagramUrl: "", facebookUrl: "", tiktokUrl: "", nit: "", quotationTerms: "" };

test("a WhatsApp is international with «+», or a Colombian mobile when the business is in Colombia", () => {
  for (const value of ["3001234567", "300 123 4567", "(300) 123-4567", "57 300 123 4567", "+57 300 123 4567"]) assert.equal(normalizeWhatsappPhone(value, "CO"), "+573001234567", value);
  for (const country of ["CO", "MX"]) assert.equal(normalizeWhatsappPhone("+52 55 1234 5678", country), "+525512345678");
  assert.equal(normalizeWhatsappPhone("+57 300 123 4567", "MX"), "+573001234567");
  for (const value of ["", "6012345678", "30012345", "+57 300 123", "+0123456789", "+1234567890123456", "300 ABC 4567"]) assert.equal(normalizeWhatsappPhone(value, "CO"), null, value);
  // Before C-7 a number without code was always Colombian.
  for (const value of ["3001234567", "573001234567", "5512345678"]) assert.equal(normalizeWhatsappPhone(value, "MX"), null, value);
});

test("the save is the whole ficha: trims, empty is no data, and Colombia without a country", () => {
  const { operationId: _operationId, ...data } = saveBusinessProfileSchema.parse({ ...op(), expectedVersion: 0, ...form });
  assert.deepEqual(data, { expectedVersion: 0, businessName: "Mi negocio", country: "CO", whatsappPhone: "+573001234567", description: null, whatsappMessage: null, phone: null, email: null, address: null, businessHours: null, mapUrl: null, instagramUrl: null, facebookUrl: null, tiktokUrl: null, nit: null, quotationTerms: null });
  const { nit: _nit, ...incomplete } = form;
  assert.equal(saveBusinessProfileSchema.safeParse({ ...op(), expectedVersion: 0, ...incomplete }).success, false, "a field left out is not deleted by accident");
});

test("the data of the business replace only what the query already selected", () => {
  const row = { id: "s", name: "Vieja", logoUrl: null, template: "GRID" };
  assert.deepEqual(withBusiness(row, business), { id: "s", name: "Mi negocio", logoUrl: "owner/business/logo.png", template: "GRID" });
  assert.equal(withBusiness(row, { ...business, saved: false }), row);
});

// ---- HTTP ----
type Call = (method: string, path: string, body?: object) => Promise<{ status: number; cache: string | null; body: Record<string, unknown> }>;
async function withApi(repository: Partial<Record<keyof BusinessProfileRepository, (...args: never[]) => unknown>>, run: (call: Call, files: string[]) => Promise<void>, signedIn = true) {
  const files: string[] = [];
  const auth = async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => { if (signedIn) req.user = { id: "owner" } as AuthenticatedRequest["user"]; req.business = req.user && { id: req.user.id }; next(); return undefined; };
  const deps = {
    sign: async (paths: string[]) => new Map(paths.map(path => [path, `https://example.invalid/${path}`])),
    upload: async (_bytes: Buffer, path: string, type: string) => { files.push(`+${path}|${type}`); }, remove: async (path: string) => { files.push(`-${path}`); },
  };
  const app = express().use(express.json()).use("/", makeBusinessProfileRouter(repository as unknown as BusinessProfileRepository, auth, deps));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  try {
    await run(async (method, path, body) => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method, ...(body instanceof FormData ? { body } : body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
      return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json().catch(() => ({})) as Record<string, unknown> };
    }, files);
  } finally { server.closeAllConnections(); server.close(); }
}

test("HTTP: the read signs the logo and never answers its path; without a session there is nothing", async () => {
  await withApi({ get: () => business }, async call => {
    const reply = await call("GET", "/"), { name, saved, version, logoUrl, ...data } = business;
    assert.deepEqual([reply.status, reply.cache, reply.body], [200, "private, no-store", { result: { saved, version, profile: { businessName: name, ...data, logoUrl: `https://example.invalid/${logoUrl}` } } }]);
  });
  await withApi({}, async call => { for (const [method, path] of [["GET", "/"], ["PUT", "/"], ["DELETE", "/logo"]] as const) assert.equal((await call(method, path, method === "GET" ? undefined : op())).status, 401); }, false);
});

test("HTTP: each wrong field has its message in Spanish and nothing is written", async () => {
  const wrong: Record<string, unknown> = {
    businessName: " ", description: "x".repeat(501), country: "XX", whatsappPhone: "601 234 5678", whatsappMessage: "x".repeat(501), phone: "abc", email: "correo", address: "x".repeat(251), businessHours: "x".repeat(501),
    mapUrl: "maps.example", instagramUrl: "javascript:alert(1)", facebookUrl: "ftp://example.invalid", tiktokUrl: "@tienda", nit: "ABC", quotationTerms: "x".repeat(4001),
  };
  await withApi({}, async call => {
    for (const [field, value] of Object.entries(wrong)) {
      const reply = await call("PUT", "/", { ...op(), expectedVersion: 0, ...form, [field]: value });
      assert.deepEqual([reply.status, reply.body.error, Object.keys(reply.body.fields as object)], [400, "INVALID_BUSINESS_INPUT", [field]], field);
      assert.match((reply.body.fields as Record<string, string>)[field]!, /^[A-ZÁÉÍÓÚ].*\.$|https:\/\/$/);
    }
    for (const country of ["co", "COL", 57]) assert.equal((await call("PUT", "/", { ...op(), expectedVersion: 0, ...form, country })).status, 400);
    for (const extra of [{ ownerId: "other" }, { logoUrl: "x/business/y.png" }, { version: 9 }]) assert.equal((await call("PUT", "/", { ...op(), expectedVersion: 0, ...form, ...extra })).status, 400, "only the fields of the form");
  });
});

test("HTTP: the logo goes to the folder of the account, and a file the ficha does not use is removed", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ9kAAAAASUVORK5CYII=", "base64");
  const body = (expectedVersion = "3") => { const data = new FormData(); data.set("operationId", randomUUID()); data.set("expectedVersion", expectedVersion); data.set("image", new Blob([png], { type: "image/png" }), "logo.png"); return data; };
  let saved = "", outcome: "ok" | "retry" | "conflict" = "ok";
  const setLogo = (_owner: string, _input: object, path: string) => { saved = path; if (outcome === "conflict") throw new InventoryV2Error("VERSION_CONFLICT"); return { result: business, idempotent: outcome === "retry" }; };
  await withApi({ setLogo }, async (call, files) => {
    assert.equal((await call("POST", "/logo", body())).status, 200);
    assert.match(saved, /^owner\/business\/[0-9a-f-]{36}\.png$/); assert.deepEqual(files, [`+${saved}|image/png`]);
    for (const next of ["retry", "conflict"] as const) {
      outcome = next; files.length = 0;
      const reply = await call("POST", "/logo", body());
      assert.deepEqual([reply.status, files], [next === "retry" ? 200 : 409, [`+${saved}|image/png`, `-${saved}`]]);
    }
    files.length = 0; assert.equal((await call("POST", "/logo", body("0"))).status, 400); assert.deepEqual(files, [], "a wrong request uploads nothing");
    const empty = body(); empty.delete("image"); assert.equal((await call("POST", "/logo", empty)).body.error, "LOGO_REQUIRED");
  });
});

test("HTTP: an unexpected failure says nothing about the inside", async () => {
  const log = console.error, lines: unknown[][] = []; console.error = (...values) => { lines.push(values); };
  try {
    await withApi({ get: () => { throw new Error("column business_profiles.secret +573001234567"); } }, async call => {
      const reply = await call("GET", "/");
      assert.deepEqual([reply.status, reply.body], [500, { error: "BUSINESS_UNAVAILABLE", message: "No se pudo completar la operación. Puedes reintentar." }]);
      assert.deepEqual(lines, [["BUSINESS_UNAVAILABLE", "Error"]]);
    });
  } finally { console.error = log; }
});
