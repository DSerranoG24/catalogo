import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { makeServiceSecret, ServiceSecretError } from "./service-secret";

const key = () => randomBytes(32).toString("base64");
const code = (run: () => unknown) => { try { run(); return "OK"; } catch (error) { assert.ok(error instanceof ServiceSecretError); return error.code; } };
const k1 = key(), k2 = key();

test("cifra y descifra; cada cifrado es distinto y nunca contiene el valor", () => {
  const secret = makeServiceSecret(() => `k1:${k1}`);
  const [a, b] = [secret.encrypt("cuenta", "orden", "ñ-4821"), secret.encrypt("cuenta", "orden", "ñ-4821")];
  assert.notEqual(a, b);
  assert.match(a, /^v1\.k1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{2,}$/);
  assert.ok(!a.includes("4821"));
  assert.equal(secret.decrypt("cuenta", "orden", a), "ñ-4821");
  assert.ok(secret.encrypt("cuenta", "orden", "x".repeat(200)).length <= 1000);
});

test("el texto cifrado no sirve en otra orden, en otra cuenta ni alterado", () => {
  const secret = makeServiceSecret(() => `k1:${k1}`);
  const stored = secret.encrypt("cuenta", "orden", "1234");
  assert.equal(code(() => secret.decrypt("cuenta", "otra", stored)), "SERVICE_SECRET_INVALID");
  assert.equal(code(() => secret.decrypt("otra", "orden", stored)), "SERVICE_SECRET_INVALID");
  const parts = stored.split(".");
  parts[3] = randomBytes(16).toString("base64url");
  assert.equal(code(() => secret.decrypt("cuenta", "orden", parts.join("."))), "SERVICE_SECRET_INVALID");
  parts[3] = randomBytes(4).toString("base64url");
  assert.equal(code(() => secret.decrypt("cuenta", "orden", parts.join("."))), "SERVICE_SECRET_INVALID");
  assert.equal(code(() => secret.decrypt("cuenta", "orden", "1234")), "SERVICE_SECRET_INVALID");
});

test("sin clave, o con la variable mal escrita, el campo queda desactivado y nunca se cifra con otra cosa", () => {
  for (const value of [undefined, "", "   ", "k1", `k1:${k1.slice(0, 20)}`, `:${k1}`, `k1:${k1},`, `k1:${k1},k1:${k2}`, `k1:${k1},k2:corta`, k1]) {
    const secret = makeServiceSecret(() => value);
    assert.equal(secret.available(), false);
    assert.equal(code(() => secret.encrypt("c", "o", "1234")), "SERVICE_SECRET_UNAVAILABLE");
    assert.equal(code(() => secret.decrypt("c", "o", "v1.k1.a.b.c")), "SERVICE_SECRET_UNAVAILABLE");
  }
});

test("rotación: la primera clave cifra, la anterior sigue descifrando; retirada, ya no se puede leer", () => {
  const old = makeServiceSecret(() => `k1:${k1}`).encrypt("c", "o", "1234");
  const rotated = makeServiceSecret(() => `k2:${k2},k1:${k1}`);
  assert.equal(rotated.decrypt("c", "o", old), "1234");
  assert.ok(rotated.encrypt("c", "o", "1234").startsWith("v1.k2."));
  assert.equal(code(() => makeServiceSecret(() => `k2:${k2}`).decrypt("c", "o", old)), "SERVICE_SECRET_UNAVAILABLE");
});

test("los errores no llevan el valor", () => {
  const secret = makeServiceSecret(() => `k1:${k1}`);
  assert.equal(code(() => secret.encrypt("c", "o", "")), "SERVICE_SECRET_INVALID");
  try { secret.encrypt("c", "o", "secreto".repeat(50)); assert.fail(); }
  catch (error) { assert.ok(!String((error as Error).stack).includes("secretosecreto")); }
});
