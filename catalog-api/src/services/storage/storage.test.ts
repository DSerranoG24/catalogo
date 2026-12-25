import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { r2Double } from "../../scripts/local-r2-double";
import { storageDouble } from "../../scripts/local-storage-double";
import { isPrivateFilePath, isR2FilePath, isStoredFilePath, r2FileId, thumbnailPath } from "../storage-path";
import { createStorage, r2Config } from ".";
import { presignedQuery, signedHeaders } from "./s3-signature";

const id = () => randomUUID(), inR2 = () => r2FileId(randomUUID());
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3]);

test("P-2: the signature gives the results of the examples AWS publishes", () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html and sigv4-query-string-auth.html
  const example = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" }, now = new Date("2013-05-24T00:00:00Z"), host = "examplebucket.s3.amazonaws.com";
  const authorization = (query: Record<string, string>, path = "/", headers = {}) => signedHeaders({ method: "GET", host, path, query, headers }, example, now).authorization;
  assert.match(authorization({}, "/test.txt", { range: "bytes=0-9" })!, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  assert.match(authorization({ lifecycle: "" })!, /Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543$/);
  assert.match(authorization({ "max-keys": "2", prefix: "J" })!, /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);
  assert.match(presignedQuery({ host, path: "/test.txt", ttl: 86400 }, example, now), /&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

test("P-2: where a file is, by the version of the UUID of its name", () => {
  const old = `${id()}/inventory/${id()}/${id()}.webp`, next = `${id()}/inventory/${id()}/${inR2()}.webp`;
  assert.deepEqual([isR2FilePath(old), isR2FilePath(next), isR2FilePath(thumbnailPath(next)!), isStoredFilePath(next)], [false, true, true, true]);
  // The folders are ids of version 4, and only the name counts.
  assert.equal(isR2FilePath(`${inR2()}/inventory/${inR2()}/${id()}.webp`), false);
  assert.match(inR2(), /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const service = `${id()}/service/${id()}/${inR2()}.webp`;
  assert.deepEqual([isStoredFilePath(service), isPrivateFilePath(service), isPrivateFilePath(thumbnailPath(service)!), isPrivateFilePath(next)], [true, true, true, false]);
});

test("P-2: the variables are checked at the start, and the messages never carry their values", () => {
  const supabase = { SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SECRET_KEY: "clave" };
  const complete = { STORAGE_PROVIDER: "r2", R2_ACCOUNT_ID: "a".repeat(32), R2_ACCESS_KEY_ID: "id-valor", R2_SECRET_ACCESS_KEY: "secreto-valor", R2_PUBLIC_BUCKET: "uno", R2_PRIVATE_BUCKET: "dos", R2_PUBLIC_BASE_URL: "https://pub-x.r2.dev/" };
  assert.equal(createStorage(supabase).provider, "supabase", "without STORAGE_PROVIDER nothing changes");
  assert.equal(createStorage({ ...supabase, R2_ACCOUNT_ID: "a" }).r2, null, "variables written one by one do not stop the API");
  assert.equal(createStorage(complete).supabase, null, "once everything is moved, Supabase Storage can leave");
  assert.deepEqual([r2Config(complete, true)!.endpoint, r2Config(complete, true)!.publicBaseUrl], [`https://${"a".repeat(32)}.r2.cloudflarestorage.com`, "https://pub-x.r2.dev"]);
  for (const [change, message] of [
    [{ STORAGE_PROVIDER: "s3" }, /STORAGE_PROVIDER/], [{ R2_SECRET_ACCESS_KEY: " ", R2_ACCOUNT_ID: undefined }, /^Faltan variables de R2: R2_ACCOUNT_ID, R2_SECRET_ACCESS_KEY$/], [{ R2_ACCOUNT_ID: "mi-cuenta" }, /R2_ACCOUNT_ID/],
    [{ R2_PRIVATE_BUCKET: "uno" }, /buckets distintos/], [{ R2_PUBLIC_BASE_URL: "http://pub-x.r2.dev" }, /https/], [{ R2_PUBLIC_BASE_URL: "pub-x.r2.dev" }, /R2_PUBLIC_BASE_URL/],
    [{ R2_TEST_ENDPOINT: "https://example.com" }, /R2_TEST_ENDPOINT/], [{ STORAGE_PROVIDER: "supabase" }, /SUPABASE_URL/],
  ] as const) assert.throws(() => createStorage({ ...complete, ...change }), (error: Error) => message.test(error.message) && !/valor|mi-cuenta/.test(error.message));
  assert.equal(r2Config({ ...complete, NODE_ENV: "production", R2_TEST_ENDPOINT: "http://127.0.0.1:1" }, true)!.endpoint.endsWith(".r2.cloudflarestorage.com"), true, "never in production");
});

test("P-2: a public file has a stable URL for a year; a private one is only opened with a signature that expires", async () => {
  const r2 = await r2Double();
  try {
    const store = createStorage(r2.env).r2!, photo = `${id()}/inventory/${id()}/${inR2()}.jpg`, customer = `${id()}/service/${id()}/${inR2()}.jpg`;
    await store.put(photo, jpeg, { contentType: "image/jpeg" }); await store.put(customer, jpeg, { contentType: "image/jpeg" });
    assert.deepEqual([[...r2.publicFiles.keys()], [...r2.privateFiles.keys()]], [[photo], [customer]]);
    assert.equal(store.publicUrl(photo), `${r2.publicUrl}/${photo}`); assert.equal(store.publicUrl(customer), null); assert.equal(store.publicUrl("manual/photo.jpg"), null);
    const open = await fetch(store.publicUrl(photo)!);
    assert.deepEqual([open.status, open.headers.get("cache-control"), Buffer.from(await open.arrayBuffer())], [200, "public, max-age=31536000, immutable", jpeg]);
    assert.equal((await fetch(`${r2.publicUrl}/${customer}`)).status, 404, "the private one is not in the public address");
    // T-3: a signature with time to spare to open the file, and a short one of its own to see it expire (1 s was not enough on a slow computer).
    const url = (await store.signedUrl(customer, 60))!, short = (await store.signedUrl(customer, 1))!, signed = await fetch(url);
    assert.deepEqual([signed.status, signed.headers.get("cache-control")], [200, "private, no-store"]);
    assert.equal((await fetch(url.split("?")[0]!)).status, 403, "without the signature");
    assert.equal((await fetch(url.replace(customer, photo))).status, 403, "for another file");
    assert.equal((await fetch(url, { method: "DELETE" })).status, 403, "only to read");
    await new Promise(resolve => setTimeout(resolve, 2_100)); assert.equal((await fetch(short)).status, 403, "expired"); assert.equal((await fetch(url)).status, 200, "the other is still valid");
    assert.ok(!url.includes(r2.env.R2_SECRET_ACCESS_KEY));
  } finally { r2.close(); }
});

test("P-2: read, remove, lists of several pages, retries and refused paths in R2", async () => {
  const r2 = await r2Double();
  try {
    const store = createStorage(r2.env).r2!, owner = id(), item = id(), paths = Array.from({ length: 8 }, () => `${owner}/inventory/${item}/${inR2()}.png`).sort();
    for (const path of paths) await store.put(path, jpeg, { contentType: "image/png" });
    await store.put(`${owner}/service/${id()}/${inR2()}.png`, jpeg, { contentType: "image/png" });
    assert.deepEqual((await store.list(owner, 0, 100)).map(entry => [entry.name, entry.folder]), [["inventory", true], ["service", true]], "both buckets");
    const listed = [...await store.list(`${owner}/inventory/${item}`, 0, 5), ...await store.list(`${owner}/inventory/${item}`, 5, 5)];
    assert.deepEqual(listed.map(entry => `${owner}/inventory/${item}/${entry.name}`), paths); assert.ok(listed.every(entry => entry.bytes === jpeg.length && entry.createdAt));
    assert.deepEqual([await store.exists(paths[0]!), await store.exists(paths[0]!.replace(".png", ".webp"))], [{ bytes: jpeg.length }, null]);
    assert.deepEqual([await store.get(paths[0]!, 100), await store.get(paths[0]!, 3), await store.get(paths[0]!.replace(".png", ".webp"), 100)], [jpeg, null, null]);
    r2.state.failures = 2; assert.deepEqual(await store.exists(paths[1]!), { bytes: jpeg.length }, "two failures and the third time");
    r2.state.failures = 3; await assert.rejects(store.exists(paths[1]!), (error: Error) => error.message === "STORAGE_UNAVAILABLE");
    await store.delete([paths[0]!, paths[0]!, paths[0]!.replace(".png", ".webp")]); assert.equal(r2.publicFiles.size, 7);
    for (const path of [`${owner}/inventory/${item}/${id()}.png`, "manual/photo.png", `../${paths[1]}`]) await assert.rejects(store.put(path, jpeg, { contentType: "image/png" }), /INVALID_STORAGE_PATH/);
    const wrong = createStorage({ ...r2.env, R2_SECRET_ACCESS_KEY: "otra" }).r2!;
    await assert.rejects(wrong.put(paths[0]!, jpeg, { contentType: "image/png" }), (error: Error) => error.message === "STORAGE_UPLOAD_FAILED");
  } finally { r2.close(); }
});

test("P-2: both providers live together: each file where its name says, lists through both and removals in each one", async () => {
  const r2 = await r2Double(), supabase = await storageDouble();
  try {
    const env = { ...r2.env, SUPABASE_URL: supabase.url, SUPABASE_SECRET_KEY: "tests-not-a-key" }, storage = createStorage(env), owner = id(), item = id(), folder = `${owner}/inventory/${item}`;
    const old = Array.from({ length: 130 }, () => `${folder}/${id()}.jpg`), next = Array.from({ length: 7 }, () => `${folder}/${inR2()}.jpg`);
    for (const path of old) supabase.objects.add(path);
    for (const path of next) await storage.storeOf(path)!.put(path, jpeg, { contentType: "image/jpeg" });
    assert.equal(storage.storeOf(old[0]!), storage.supabase); assert.ok(isR2FilePath(`a/${storage.newFileId()}.jpg`));
    assert.ok(!isR2FilePath(`a/${createStorage({ ...env, STORAGE_PROVIDER: "supabase" }).newFileId()}.jpg`));
    assert.equal(createStorage({ ...env, STORAGE_PROVIDER: "supabase" }).storeOf(next[0]!) !== null, true, "going back to Supabase keeps the photos of R2");
    const seen: string[] = [];
    for (let offset = 0; ; offset += 100) { const page = await storage.list(folder, offset, 100); seen.push(...page.map(entry => `${folder}/${entry.name}`)); if (page.length < 100) break; }
    assert.deepEqual(seen.sort(), [...old, ...next].sort());
    await storage.remove([old[0]!, next[0]!]); assert.deepEqual([supabase.objects.size, r2.publicFiles.size], [129, 6]);
    await assert.rejects(createStorage(r2.env).remove([old[1]!, next[1]!]), /STORAGE_NOT_CONFIGURED/); assert.deepEqual([supabase.objects.size, r2.publicFiles.size], [129, 6], "nothing halfway");
  } finally { r2.close(); supabase.server.closeAllConnections(); supabase.server.close(); }
});

test("P-2: the service: private photos for ten minutes at most, never among the public ones; Supabase restricted does not close the page", async () => {
  const r2 = await r2Double(), owner = randomUUID(), order = randomUUID();
  // The service reads its variables when it loads. Nothing listens at the address of Supabase: it is as restricted.
  Object.assign(process.env, r2.env, { SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SECRET_KEY: "tests-not-a-key" });
  const error = console.error, lines: string[] = []; console.error = (...values: unknown[]) => { lines.push(values.join(" ")); };
  try {
    const service = await import("../storage.service.js");
    const open = `${owner}/inventory/${randomUUID()}/${service.newFileId()}.webp`, closed = `${owner}/service/${order}/${service.newFileId()}.webp`, old = `${owner}/business/${randomUUID()}.png`;
    await service.uploadInventoryImage(Buffer.from("foto"), open, "image/webp");
    await service.uploadInventoryImage(Buffer.from("foto del cliente"), closed, "image/webp", Buffer.from("miniatura"));
    assert.equal(r2.publicFiles.size, 2, "without a thumbnail, the photo takes its place"); assert.equal(r2.privateFiles.size, 2);
    for (const urls of [await service.createProductImageSignedUrls([open, closed, old]), await service.createThumbnailSignedUrls([open, closed, old])]) assert.deepEqual([...urls.keys()], [open]);
    assert.equal(await service.createProductImageSignedUrl(closed), null);
    const url = new URL((await service.createPrivatePhotoUrls([closed], { ttl: 86_400 })).get(closed)!);
    assert.equal(url.searchParams.get("X-Amz-Expires"), "600"); assert.equal(await (await fetch(url)).text(), "foto del cliente");
    assert.equal(await (await fetch((await service.createPrivatePhotoUrls([closed], { small: true })).get(closed)!)).text(), "miniatura");
    await assert.rejects(service.createPrivatePhotoUrls([open]), /NOT_A_PRIVATE_PATH/);
    assert.deepEqual(lines, ["LEGACY_STORAGE_UNAVAILABLE"], "once a minute, without paths");
    await service.deleteProductImageFile(closed); await service.deleteProductImageFile(open); assert.equal(r2.publicFiles.size + r2.privateFiles.size, 0);
  } finally { console.error = error; r2.close(); }
});
