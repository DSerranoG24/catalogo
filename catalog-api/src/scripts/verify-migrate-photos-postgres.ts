import "./local-db-test-guard";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";
import { r2Double } from "./local-r2-double";

/**
 * P-2 (docs/despliegue-p-2.md): the script that moves the photos from a simulated Supabase to a simulated R2, on real PostgreSQL and as the owner
 * runs it: --dry-run, a cut in the middle, the rest, once more without doing anything, and --delete-source. Then the orphan review, the cleanup
 * queue and the account closure with files in both providers.
 */
type StoredObject = { bytes: Buffer; type: string };
const under = (file: string, prefix: string) => !prefix || file.startsWith(`${prefix}/`);
const inside = (file: string, prefix: string) => prefix ? file.slice(prefix.length + 1) : file;
async function fileServer() {
  const started = new Date().toISOString(), objects = new Map<string, StoredObject>(), counts = { download: 0, upload: 0, removed: 0 }, root = "/storage/v1/object/product-images/";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const at = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname), body = Buffer.concat(chunks);
      const reply = (status: number, value: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
      if (req.method === "POST" && at === "/storage/v1/object/list/product-images") {
        const { prefix, limit, offset } = JSON.parse(body.toString()) as { prefix: string; limit: number; offset: number };
        const names = new Map<string, number | null>();
        for (const [file, object] of objects) if (under(file, prefix)) { const [name, ...rest] = inside(file, prefix).split("/"); names.set(name!, rest.length ? null : object.bytes.length); }
        const date = started;
        return reply(200, [...names].sort(([a], [b]) => a < b ? -1 : 1).slice(offset, offset + limit).map(([name, size]) => ({ name, id: size === null ? null : randomUUID(), created_at: size === null ? null : date, updated_at: size === null ? null : date, metadata: size === null ? null : { size } })));
      }
      if (req.method === "DELETE" && at === "/storage/v1/object/product-images") return reply(200, (JSON.parse(body.toString()) as { prefixes: string[] }).prefixes.filter(file => { counts.removed++; return objects.delete(file); }).map(name => ({ name })));
      if (!at.startsWith(root)) return reply(404, { message: "UNEXPECTED" });
      const file = at.slice(root.length), object = objects.get(file);
      if (req.method === "GET") { if (!object) return reply(400, { message: "Object not found" }); counts.download++; res.writeHead(200, { "Content-Type": object.type }); return res.end(object.bytes); }
      if (object && req.headers["x-upsert"] !== "true") return reply(400, { statusCode: "409", message: "The resource already exists" });
      counts.upload++; objects.set(file, { bytes: body, type: String(req.headers["content-type"]) });
      return reply(200, { Id: randomUUID(), Key: file });
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { objects, counts, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function main() {
  const { db, close } = await createMigratedSchema("migrate_photos");
  const old = await fileServer(), r2 = await r2Double(), passed: string[] = [];
  let disconnect = async () => {};
  try {
    const { deleteSources, loadSharp, makeEncoder, migratedPath, migratePhotos, readRoutes, routeRecorder, ROUTES_FILE } = await import("./migrate-photos.js");
    const { createStorage } = await import("../services/storage/index.js");
    const { isR2FilePath, r2FileId, thumbnailPath } = await import("../services/storage-path.js");
    const { runProductImageCleanupBatch } = await import("../services/product-image-cleanup-worker.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    const { makeStorageOrphansService } = await import("../services/storage-orphans.service.js");
    const { queueOrphans, readStorageReferences } = await import("../repositories/storage-orphans.repository.js");
    disconnect = async () => { const { prisma } = await import("../config/prisma.js"); await prisma.$disconnect(); };
    const sharp = loadSharp(), encoder = makeEncoder(sharp), raw = sharp as unknown as (input: Buffer, options: object) => ReturnType<typeof sharp>;
    const LIMIT = 300 * 1024, SMALL = 40 * 1024;
    const both = { ...r2.env, SUPABASE_URL: old.url, SUPABASE_SECRET_KEY: "tests-not-a-key" }, storage = createStorage(both);

    // A photo of a phone: the pixels lie on their side, with the place where it was taken.
    const picture = async (width: number, height: number, quality: number): Promise<Buffer> => {
      const noise = randomBytes(Math.ceil(width / 4) * Math.ceil(height / 4) * 3);
      return raw(noise, { raw: { width: Math.ceil(width / 4), height: Math.ceil(height / 4), channels: 3 } })
        .resize(width, height).withExif({ IFD0: { Model: "TELEFONO-PRIVADO" } }).withMetadata({ orientation: 6 }).jpeg({ quality }).toBuffer();
    };
    const heavy = await picture(3200, 2400, 92), light = await picture(800, 600, 60), clean: Buffer = await sharp(light).jpeg({ quality: 60 }).toBuffer();
    const drawing: Buffer = await raw(randomBytes(900 * 900 * 4), { raw: { width: 900, height: 900, channels: 4 } }).png().toBuffer();
    assert.ok(heavy.length > 1024 * 1024 && light.length < LIMIT && drawing.length > LIMIT, `${heavy.length} ${light.length} ${drawing.length}`);
    assert.ok(heavy.includes("TELEFONO-PRIVADO") && light.includes("TELEFONO-PRIVADO") && !clean.includes("TELEFONO-PRIVADO"));

    const account = async () => {
      const owner = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name: "Dueña" } })).id;
      const product = (await db.inventoryProduct.create({ data: { ownerId: owner, name: "Funda" } })).id;
      const item = (await db.inventoryItem.create({ data: { userId: owner, productId: product, name: "Funda", sku: "F-1", stock: 1 } })).id;
      const catalog = (await db.catalog.create({ data: { userId: owner, name: "Tienda", slug: `t-${owner}` } })).id;
      return { owner, product, item, catalog };
    };
    const a = await account(), b = await account();
    const put = (file: string, bytes: Buffer, type = "image/jpeg") => { old.objects.set(file, { bytes, type }); return file; };
    const image = (storagePath: string, position: number) => db.inventoryItemImage.create({ data: { inventoryItemId: a.item, storagePath, position, isPrimary: position === 0 } });
    const shared = put(`${a.owner}/inventory/products/${a.product}/${randomUUID()}.jpeg`, heavy);
    await db.inventoryProductImage.create({ data: { ownerId: a.owner, productId: a.product, storagePath: shared, isPrimary: true } }); await image(shared, 0);
    const variant = put(`${a.owner}/inventory/${a.item}/${randomUUID()}.jpeg`, heavy); await image(variant, 1);
    const located = put(`${a.owner}/inventory/${a.item}/${randomUUID()}.jpeg`, light); await image(located, 2);
    const ready = put(`${a.owner}/inventory/${a.item}/${randomUUID()}.jpeg`, clean); put(thumbnailPath(ready)!, clean.subarray(0, 900)); await image(ready, 3);
    const gone = `${a.owner}/inventory/${a.item}/${randomUUID()}.jpeg`; await image(gone, 4);
    const banner = put(`${a.catalog}/banners/${randomUUID()}.jpeg`, heavy);
    await db.catalogBanner.create({ data: { catalogId: a.catalog, imagePath: banner, title: "Promoción", linkType: "PRODUCT", linkValue: a.product } });
    const logo = put(`${a.owner}/business/${randomUUID()}.png`, drawing, "image/png");
    await db.businessProfile.create({ data: { ownerId: a.owner, businessName: "Tienda", logoUrl: logo } });
    await db.catalog.update({ where: { id: a.catalog }, data: { logoUrl: logo } });
    const neighbor = put(`${b.owner}/inventory/products/${b.product}/${randomUUID()}.jpeg`, heavy);
    await db.inventoryProductImage.create({ data: { ownerId: b.owner, productId: b.product, storagePath: neighbor, isPrimary: true } });
    // Uploaded after P-2 was published: it is already in R2.
    const fresh = `${a.owner}/inventory/${a.item}/${storage.newFileId()}.webp`;
    for (const file of [fresh, thumbnailPath(fresh)!]) await storage.r2!.put(file, clean, { contentType: "image/webp" });
    await image(fresh, 5);
    // Nobody uses it: it is not moved, and --delete-source does not touch it.
    const orphan = put(`${a.owner}/inventory/${a.item}/${randomUUID()}.jpeg`, clean);
    const originals = [shared, variant, located, ready, banner, logo, neighbor];
    const rows = async () => JSON.stringify([await db.inventoryItemImage.findMany({ orderBy: { id: "asc" } }), await db.inventoryProductImage.findMany({ orderBy: { id: "asc" } }), await db.catalogBanner.findMany(), await db.catalog.findMany({ orderBy: { id: "asc" } }), await db.businessProfile.findMany(), await db.productImageCleanupTask.count()]);

    /** The command of the runbook, in its own process and with only what the owner writes in the terminal. */
    const command = async (args: string[], omit: string[] = [], input = "") => {
      const { STORAGE_PROVIDER: _unused, ...typed } = both, env: NodeJS.ProcessEnv = { DATABASE_URL: process.env.DATABASE_URL, ...typed };
      for (const name of ["PATH", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOME"]) if (process.env[name]) env[name] = process.env[name];
      for (const name of omit) delete env[name];
      const child = spawn(process.execPath, [path.resolve(__dirname, "migrate-photos.js"), ...args], { env, windowsHide: true }); child.stdin.end(input); // what the owner types
      let text = ""; child.stdout.on("data", chunk => { text += String(chunk); }); child.stderr.on("data", chunk => { text += String(chunk); });
      const [status] = await once(child, "exit") as [number];
      for (const secret of [a.owner, b.owner, "tests-not-a-key", r2.env.R2_SECRET_ACCESS_KEY, r2.env.R2_ACCESS_KEY_ID, r2.env.R2_ACCOUNT_ID, "postgresql:", "http://"]) assert.ok(!text.includes(secret), "no account, key or URL in the output");
      return { status, text };
    };

    const without = await command(["--dry-run"], ["SUPABASE_SECRET_KEY", "R2_PRIVATE_BUCKET"]);
    assert.equal(without.status, 1); assert.match(without.text, /Escribe en esta terminal: SUPABASE_SECRET_KEY, R2_PRIVATE_BUCKET /);
    // P-3: the folder of the file of routes, outside the repository; --ejecutar and --deshacer need it.
    const journal = await fs.mkdtemp(path.join(os.tmpdir(), "catalog-routes-")), routes = path.join(journal, ROUTES_FILE), repository = path.resolve(__dirname, "../../src");
    for (const args of [["--borrar"], ["--ejecutar", "--delete-source"], ["--ejecutar", "--dry-run"], ["--ejecutar"], ["--deshacer"], ["--ejecutar", "--registro"], ["--delete-source", "--registro", journal], ["--ejecutar", "--deshacer", "--registro", journal]]) assert.equal((await command(args)).status, 1, args.join(" "));
    const inRepository = await command(["--ejecutar", "--registro", repository]); assert.equal(inRepository.status, 1); assert.match(inRepository.text, /dentro de un repositorio/);
    const noJournal = await command(["--deshacer", "--registro", journal]); assert.equal(noJournal.status, 1); assert.match(noJournal.text, /No está rutas-fotos-r2\.jsonl/);
    passed.push("pide en la terminal lo que falta y no acepta otras opciones ni combinaciones; --registro va fuera del repositorio");

    const before = await rows(), files = [old.objects.size, r2.publicFiles.size];
    for (const args of [["--dry-run"], []]) {
      const dry = await command(args);
      assert.equal(dry.status, 0, dry.text);
      assert.match(dry.text, /Ensayo: no se cambió nada/); assert.match(dry.text, /en la base: 9\n/); assert.match(dry.text, /Ya estaban en R2: 1\n/);
      assert.match(dry.text, /Se reducirían y copiarían: 5\n/); assert.match(dry.text, /Se copiarían \(ya pesan poco\): 2\n/); assert.match(dry.text, /Sin archivo en Supabase \(no se tocan\): 1\n/);
    }
    assert.deepEqual([await rows(), [old.objects.size, r2.publicFiles.size], old.counts], [before, files, { download: 0, upload: 0, removed: 0 }]);
    passed.push("--dry-run (y sin opción): lista y estima sin descargar, subir ni cambiar nada");

    const early = await command(["--delete-source"]);
    assert.equal(early.status, 2, early.text); assert.match(early.text, /No se borró nada: 7 todavía en Supabase/); assert.equal(old.counts.removed, 0);
    passed.push("--delete-source antes de migrar: se niega y no borra nada");

    // The cut: the second photo is already in R2 and its row does not name it yet.
    let copies = 0;
    await assert.rejects(migratePhotos({ database: db, source: storage.supabase!, target: storage.r2!, encoder, log: () => {}, record: routeRecorder(routes), afterCopy: () => { if (++copies === 2) throw new Error("CUT"); } }, true), /CUT/);
    const downloadsAtCut = old.counts.download; assert.equal(downloadsAtCut, 2);
    const halfway = await command(["--dry-run"]); assert.match(halfway.text, /Se retomarían de una ejecución cortada: 1\n/); assert.match(halfway.text, /Ya estaban en R2: 2\n/);
    // R2 fails for a moment: the request is repeated.
    r2.state.failures = 2;
    const done = await command(["--ejecutar", "--registro", journal]);
    assert.equal(done.status, 0, done.text); assert.match(done.text, /Retomadas de una ejecución cortada: 1\n/);
    assert.equal(old.counts.download, originals.length, "each original is downloaded once");
    for (const file of [...originals, orphan]) assert.ok(old.objects.has(file)); assert.deepEqual([old.counts.upload, old.counts.removed], [0, 0]);
    assert.equal(await db.productImageCleanupTask.count(), 0, "nothing is queued for removal");
    passed.push("tras un corte retoma la copia hecha sin volver a descargarla; Supabase conserva todo");

    const expected = Object.fromEntries(([[shared, "webp"], [variant, "webp"], [located, "webp"], [ready, "jpeg"], [banner, "webp"], [logo, "png"], [neighbor, "webp"]] as const).map(([file, extension]) => [file, migratedPath(file, extension)])) as Record<string, string>;
    const own = async () => (await db.inventoryItemImage.findMany({ where: { inventoryItemId: a.item }, orderBy: { position: "asc" } })).map(row => row.storagePath);
    assert.deepEqual(await own(), [expected[shared], expected[variant], expected[located], expected[ready], gone, fresh]);
    assert.equal((await db.inventoryProductImage.findFirstOrThrow({ where: { ownerId: a.owner } })).storagePath, expected[shared]);
    assert.equal((await db.inventoryProductImage.findFirstOrThrow({ where: { ownerId: b.owner } })).storagePath, expected[neighbor]);
    assert.equal((await db.catalogBanner.findFirstOrThrow()).imagePath, expected[banner]);
    assert.deepEqual([(await db.businessProfile.findFirstOrThrow()).logoUrl, (await db.catalog.findUniqueOrThrow({ where: { id: a.catalog } })).logoUrl], [expected[logo], expected[logo]]);
    assert.equal(r2.privateFiles.size, 0);
    for (const [original, file] of Object.entries(expected)) {
      assert.ok(isR2FilePath(file)); assert.equal(path.posix.dirname(file), path.posix.dirname(original), "the same folder");
      const object = r2.publicFiles.get(file)!, thumbnail = thumbnailPath(file);
      assert.ok(object.bytes.length <= LIMIT, `${object.bytes.length}`); assert.ok(!object.bytes.includes("TELEFONO-PRIVADO"), "what the camera wrote never reaches the public bucket");
      assert.equal(object.cacheControl, "public, max-age=31536000, immutable");
      const size = await sharp(object.bytes).metadata() as { width: number; height: number }; assert.ok(Math.max(size.width, size.height) <= 1600);
      if ([variant, located].includes(original)) assert.ok(size.height > size.width, "the orientation of the phone is in the pixels");
      const answer = await fetch(storage.r2!.publicUrl(file)!); assert.equal(answer.status, 200); assert.deepEqual(Buffer.from(await answer.arrayBuffer()), object.bytes);
      if (original === banner) { assert.equal(thumbnail, null); continue; }
      const little = r2.publicFiles.get(thumbnail!)!, side = await sharp(little.bytes).metadata() as { width: number; height: number };
      assert.ok(little.bytes.length <= SMALL && Math.max(side.width, side.height) <= 400, `${little.bytes.length}`); assert.ok(!little.bytes.includes("TELEFONO-PRIVADO"));
    }
    assert.deepEqual(r2.publicFiles.get(expected[ready]!)!.bytes, clean, "light and clean: the same bytes");
    passed.push("cada foto queda en R2 en 300 KB o menos, sin datos de la cámara y con su miniatura; las filas la nombran");

    const after = await rows(), calls = { ...old.counts }, puts = () => r2.state.calls.filter(call => call.startsWith("PUT")).length, written = puts();
    const again = await command(["--ejecutar", "--registro", journal]);
    assert.match(again.text, /Ya estaban en R2: 8\n/); assert.match(again.text, /Reducidas y copiadas: 0\n/);
    assert.deepEqual([await rows(), old.counts, puts()], [after, calls, written]);
    passed.push("una ejecución más no descarga, sube ni cambia nada");

    // P-3: the file of routes, and going back to Supabase with it.
    assert.deepEqual(Object.fromEntries(readRoutes(routes).map(route => [route.antigua, route.nueva])), expected, "every photo migrated, with its old and new path, once");
    assert.ok(!(await fs.readFile(routes, "utf8")).includes("Forro"), "only paths");
    const undoPreview = await command(["--deshacer", "--registro", journal, "--dry-run"]);
    assert.equal(undoPreview.status, 0, undoPreview.text); assert.match(undoPreview.text, /Ensayo: no se cambió nada/); assert.match(undoPreview.text, /Volverían a la original de Supabase: 7\n/); assert.equal(await rows(), after);
    const undone = await command(["--deshacer", "--registro", journal]);
    assert.equal(undone.status, 0, undone.text); assert.match(undone.text, /Volvieron a la original de Supabase: 7\n/);
    assert.equal(await rows(), before, "every row as before --ejecutar, updatedAt too");
    const twice = await command(["--deshacer", "--registro", journal]); assert.match(twice.text, /Volvieron a la original de Supabase: 0\n/); assert.match(twice.text, /Ya no estaban en uso [^\n]*: 7\n/); assert.equal(await rows(), before);
    const downloaded = old.counts.download, redo = await command(["--ejecutar", "--registro", journal]);
    assert.equal(redo.status, 0, redo.text); assert.match(redo.text, /Retomadas de una ejecución cortada: 7\n/); assert.equal(await rows(), after); assert.equal(old.counts.download, downloaded, "the copies in R2 are used again");
    passed.push("--deshacer devuelve cada fila a su original de Supabase con el registro; repetirlo no cambia nada y --ejecutar vuelve sin descargar");

    // A copy that disappeared from R2: the originals stay.
    const lost = expected[variant]!, kept = r2.publicFiles.get(lost)!; r2.publicFiles.delete(lost);
    const refused = await command(["--delete-source"]); assert.equal(refused.status, 2); assert.match(refused.text, /1 sin copia completa en R2/); assert.equal(old.counts.removed, 0);
    r2.publicFiles.set(lost, kept);
    const size = old.objects.size, preview = await command(["--delete-source", "--dry-run"]);
    assert.equal(preview.status, 0, preview.text); assert.match(preview.text, /Se borrarían [^\n]*: 8, /); assert.match(preview.text, /Se quedan [^\n]*: 1\n/); assert.equal(old.objects.size, size);

    // Both providers at once: the originals without use and the orphan of each side are in the review of /admin.
    const strayR2 = `${a.owner}/inventory/${a.item}/${r2FileId(randomUUID())}.webp`; await storage.r2!.put(strayR2, clean, { contentType: "image/webp" });
    const orphans = makeStorageOrphansService({ list: (prefix, offset) => storage.list(prefix, offset, 100), references: () => readStorageReferences(), queue: paths => queueOrphans(paths), now: () => Date.now() + 25 * 3_600_000 });
    assert.deepEqual((await orphans.list()).files.map(file => file.path).sort(), [...originals, thumbnailPath(ready)!, orphan, strayR2].sort());

    // P-3: nothing is removed without «BORRAR» typed in the terminal.
    for (const answer of ["", "borrar\n", "si\n"]) {
      const asked = await command(["--delete-source"], [], answer);
      assert.equal(asked.status, 2, asked.text); assert.match(asked.text, /Se van a borrar de Supabase 8 archivos \([^)]+ MB\)\. No se pueden recuperar\./); assert.match(asked.text, /No se borró nada: no escribiste BORRAR/); assert.equal(old.objects.size, size);
    }
    const removal = await command(["--delete-source"], [], "BORRAR\r\n");
    assert.equal(removal.status, 0, removal.text); assert.match(removal.text, /Borrados [^\n]*: 8, /); assert.deepEqual([...old.objects.keys()], [orphan]);
    assert.equal(await rows(), after); for (const file of Object.values(expected)) assert.ok(r2.publicFiles.has(file));
    const nothing = await deleteSources({ database: db, source: storage.supabase!, target: storage.r2!, log: () => {} }, true); assert.deepEqual([nothing.deleted, nothing.kept], [0, 1]);
    passed.push("--delete-source comprueba todo en R2, pide escribir BORRAR y borra de Supabase solo las originales migradas");
    const late = await command(["--deshacer", "--registro", journal]);
    assert.equal(late.status, 2, late.text); assert.match(late.text, /Sin original en Supabase \(se quedan en R2\): 7\n/); assert.equal(await rows(), after);
    passed.push("después de borrar, --deshacer no deja ninguna foto sin archivo");

    const review = await orphans.list(); assert.deepEqual(review.files.map(file => file.path).sort(), [orphan, strayR2].sort());
    assert.equal((await orphans.remove(review)).queued, 2);
    // The columns have no time zone and this PostgreSQL may not be in UTC, as the real one is.
    await db.productImageCleanupTask.updateMany({ data: { nextAttemptAt: new Date(0) } });
    let turns = 0; while (await runProductImageCleanupBatch(storage, db)) assert.ok(++turns < 50);
    assert.equal(await db.productImageCleanupTask.count(), 0); assert.equal(old.objects.size, 0); assert.ok(!r2.publicFiles.has(strayR2));
    passed.push("«Imágenes sin uso» y la cola recorren los dos proveedores y borran cada archivo del suyo");

    // The closure of an account with files on both sides, also its private ones.
    for (const name of ["inventory", "business"]) put(`${a.owner}/${name}/${name === "business" ? "" : `${a.item}/`}${randomUUID()}.jpeg`, clean);
    const privateFile = `${a.owner}/service/${randomUUID()}/${storage.newFileId()}.webp`;
    for (const file of [privateFile, thumbnailPath(privateFile)!]) await storage.r2!.put(file, clean, { contentType: "image/webp" });
    const neighborPrivate = `${b.owner}/service/${randomUUID()}/${storage.newFileId()}.webp`; await storage.r2!.put(neighborPrivate, clean, { contentType: "image/webp" });
    assert.equal(r2.privateFiles.size, 3); assert.ok(!r2.publicFiles.has(privateFile));
    await db.accountClosureJob.create({ data: { userId: a.owner, catalogIds: [a.catalog], phase: "PENDING", pendingPaths: [], scanQueue: [a.catalog, `${a.owner}/inventory`, `${a.owner}/service`, `${a.owner}/business`] } });
    const closing = { list: (prefix: string, offset: number) => storage.list(prefix, offset, 100), remove: storage.remove };
    for (turns = 0; (await db.accountClosureJob.findFirstOrThrow()).phase !== "COMPLETE"; turns++) { assert.ok(turns < 200, "closure"); await runAccountClosureBatch(closing, db); }
    assert.equal(old.objects.size, 0); assert.deepEqual([...r2.privateFiles.keys()], [neighborPrivate]);
    assert.deepEqual([...r2.publicFiles.keys()].sort(), [expected[neighbor]!, thumbnailPath(expected[neighbor]!)!].sort(), "only the other account keeps its files");
    passed.push("el cierre de cuenta borra los archivos de los dos proveedores y los privados, y no los de otra cuenta");
    await fs.rm(journal, { recursive: true, force: true });
    for (const line of passed) console.log(`✓ ${line}`);
    console.log(`MIGRATE_PHOTOS_OK ${passed.length}`);
  } finally { old.close(); r2.close(); await disconnect(); await close(); }
}
void main().catch(error => { console.error(error instanceof Error ? error.stack : error); process.exitCode = 1; });
