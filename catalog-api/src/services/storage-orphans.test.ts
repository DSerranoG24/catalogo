import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express, { type RequestHandler } from "express";
import { makeAdminRouter } from "../routes/admin.routes";
import { makeStorageOrphansService, ORPHAN_LIMIT, type StorageEntry } from "./storage-orphans.service";

const uuid = (number: number) => `${number.toString(16).padStart(8, "0")}-1111-4111-8111-111111111111`;
const catalog = uuid(1), user = uuid(2), HOUR = 3_600_000, start = Date.parse("2026-12-07T12:00:00.000Z");
const paths = {
  product: `${catalog}/${uuid(10)}/${uuid(20)}.png`, logo: `${catalog}/branding/${uuid(21)}.png`, banner: `${catalog}/banners/${uuid(22)}.webp`,
  category: `${catalog}/categories/${uuid(11)}/${uuid(23)}.jpg`, inventory: `${user}/inventory/${uuid(12)}/${uuid(24)}.jpeg`,
  service: `${user}/service/${uuid(13)}/${uuid(26)}.webp`, business: `${user}/business/${uuid(25)}.png`,
};

/** In-memory Storage with folders, and the references of the database. */
function bucket(files: Record<string, number | null>) {
  const state = { files: new Map(Object.entries(files)), used: [] as string[], pending: [] as string[], now: start, queued: [] as string[], lists: 0, broken: false };
  const service = makeStorageOrphansService({
    list: async (prefix, offset) => {
      state.lists++; if (state.broken) throw new Error("provider-secret");
      const root = prefix ? `${prefix}/` : "", entries = new Map<string, StorageEntry>();
      for (const [path, age] of state.files) if (path.startsWith(root)) {
        const [name, ...rest] = path.slice(root.length).split("/"), date = age === null ? null : new Date(start - age).toISOString();
        entries.set(name!, rest.length ? { name: name!, folder: true, createdAt: null, updatedAt: null, bytes: null } : { name: name!, folder: false, createdAt: date, updatedAt: date, bytes: 100 });
      }
      return [...entries.values()].sort((a, b) => a.name < b.name ? -1 : 1).slice(offset, offset + 100);
    },
    references: async () => ({ used: state.used, pending: state.pending }),
    queue: async list => { state.queued.push(...list); state.pending.push(...list); return list.length; },
    now: () => state.now,
  });
  return { state, service };
}
const old = 48 * HOUR;

test("each kind of file in use is not listed; without its row it is", async () => {
  for (const path of Object.values(paths)) {
    const { state, service } = bucket({ [path]: old });
    state.used = [path];
    assert.equal((await service.list()).total, 0, path);
    state.used = [`https://project.supabase.co/storage/v1/object/sign/product-images/${encodeURIComponent(path)}?token=secret`];
    assert.equal((await service.list()).total, 0, "an old row with the whole URL protects its file");
    state.used = []; state.pending = [path];
    const waiting = await service.list(); assert.deepEqual([waiting.total, waiting.queued], [0, 1]);
    state.pending = [];
    const review = await service.list();
    assert.deepEqual([review.total, review.files.map(file => file.path), review.totalBytes], [1, [path], 100]);
  }
});

test("P-1: a thumbnail follows its photo: used, queued or an orphan", async () => {
  const thumbnail = paths.inventory.replace(".jpeg", ".thumb.jpeg"), { state, service } = bucket({ [paths.inventory]: old, [thumbnail]: old });
  state.used = [paths.inventory]; assert.deepEqual([(await service.list()).total, (await service.list()).unknown.total], [0, 0]);
  state.used = []; state.pending = [paths.inventory];
  let review = await service.list(); assert.deepEqual([review.total, review.queued], [0, 2]);
  state.pending = []; review = await service.list();
  assert.deepEqual(review.files.map(file => file.path).sort(), [paths.inventory, thumbnail].sort());
  await service.remove(review); assert.deepEqual([...state.queued].sort(), [paths.inventory, thumbnail].sort());
  state.files.delete(paths.inventory); state.pending = []; review = await service.list();
  assert.deepEqual(review.files.map(file => file.path), [thumbnail], "a thumbnail without its photo");
});

test("a file of 24 hours or less, or without a date, is never an orphan", async () => {
  const { service } = bucket({ [paths.product]: 24 * HOUR, [paths.logo]: HOUR, [paths.banner]: null, [paths.category]: 24 * HOUR + 1 });
  const review = await service.list();
  assert.deepEqual([review.files.map(file => file.path), review.recent, review.reviewed], [[paths.category], 3, 4]);
});

test("files with a path the API does not write are shown apart and never deleted", async () => {
  const { state, service } = bucket({ "manual/photo.png": old, ".emptyFolderPlaceholder": old, [paths.product]: old });
  const review = await service.list();
  assert.deepEqual([review.total, review.unknown.total], [1, 2]);
  await service.remove(review);
  assert.deepEqual(state.queued, [paths.product]);
});

test("deleting needs the list just seen: expired, changed or invented lists are refused", async () => {
  const { state, service } = bucket({ [paths.product]: old, [paths.logo]: old });
  const review = await service.list();
  state.now = start + 15 * 60_000 + 1; await assert.rejects(service.remove(review), /ORPHAN_LIST_EXPIRED/);
  state.now = start - 1; await assert.rejects(service.remove(review), /ORPHAN_LIST_EXPIRED/);
  state.now = start + 60_000;
  await assert.rejects(service.remove({ ...review, listHash: "0".repeat(64) }), /ORPHAN_LIST_CHANGED/);
  await assert.rejects(service.remove({ ...review, listId: new Date(start + 1).toISOString() }), /ORPHAN_LIST_CHANGED/);
  state.used = [paths.logo]; await assert.rejects(service.remove(review), /ORPHAN_LIST_CHANGED/, "a file used since then");
  state.used = []; state.files.set(paths.banner, old); await assert.rejects(service.remove(review), /ORPHAN_LIST_CHANGED/, "a file not seen");
  assert.deepEqual(state.queued, []);
  state.files.delete(paths.banner);
  assert.deepEqual(await service.remove(review), { queued: 2, remaining: 0 });
  await assert.rejects(service.remove(review), /ORPHAN_LIST_CHANGED/, "the same list cannot be used twice");
});

test("a file that turns 24 hours old after listing neither enters nor invalidates the list", async () => {
  const { state, service } = bucket({ [paths.product]: old, [paths.logo]: 24 * HOUR - 1000 });
  const review = await service.list(); state.now = start + 60_000;
  assert.deepEqual(await service.remove(review), { queued: 1, remaining: 0 }); assert.deepEqual(state.queued, [paths.product]);
});

test("one execution deletes at most the files shown, across several pages of Storage", async () => {
  const files = Object.fromEntries(Array.from({ length: ORPHAN_LIMIT + 50 }, (_, index) => [`${catalog}/${uuid(10)}/${uuid(1000 + index)}.png`, old]));
  const { state, service } = bucket(files);
  const review = await service.list();
  assert.deepEqual([review.total, review.files.length, review.limit], [ORPHAN_LIMIT + 50, ORPHAN_LIMIT, ORPHAN_LIMIT]);
  assert.deepEqual(await service.remove(review), { queued: ORPHAN_LIMIT, remaining: 50 });
  assert.deepEqual(state.queued, review.files.map(file => file.path));
  assert.equal((await service.list()).total, 50);
});

test("HTTP: only an administrator, explicit confirmation, and a Storage failure never shows a partial list", async () => {
  const { state, service } = bucket({ [paths.product]: old });
  let admin = false;
  const authorize: RequestHandler = (_req, res, next) => { if (admin) next(); else res.status(404).json({ success: false, error: "ROUTE_NOT_FOUND" }); };
  const app = express(); app.use(express.json()); app.use("/admin", makeAdminRouter((_req, _res, next) => next(), authorize, undefined, service));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/admin/storage/orphans`;
  const remove = async (body: object) => { const response = await fetch(`${base}/delete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return [response.status, await response.json() as any] as const; };
  const error = console.error, logged: unknown[] = []; console.error = (...values) => { logged.push(...values); };
  try {
    assert.equal((await fetch(base)).status, 404); assert.equal((await remove({}))[0], 404); assert.equal(state.lists, 0);
    admin = true;
    const { review } = await (await fetch(base)).json() as any;
    const list = { listId: review.listId, listHash: review.listHash };
    for (const body of [{}, list, { ...list, confirmation: "eliminar" }, { ...list, confirmation: true }, { confirmation: "ELIMINAR" }, { ...list, confirmation: "ELIMINAR", paths: [paths.logo] }]) assert.equal((await remove(body))[0], 400);
    const changed = await remove({ ...list, listHash: "0".repeat(64), confirmation: "ELIMINAR" });
    assert.equal(changed[0], 409); assert.match(changed[1].message, /Vuelve a revisarlo/);
    assert.deepEqual(state.queued, []);
    state.broken = true;
    const failure = await fetch(base); assert.equal(failure.status, 503); assert.ok(!(await failure.text() + JSON.stringify(logged)).includes("secret")); state.broken = false;
    assert.deepEqual(await remove({ ...list, confirmation: "ELIMINAR" }), [200, { success: true, queued: 1, remaining: 0 }]);
  } finally { console.error = error; await new Promise(resolve => server.close(resolve)); }
});
