import "./local-db-test-guard";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { createMigratedSchema } from "./local-migrated-schema";

/**
 * P-1 (docs/despliegue-p-1.md): the script of the old photos on real PostgreSQL and files, as the owner runs it: --dry-run, a cut in the
 * middle, the rest, and once more without doing anything. Then the queue removes the originals and closing the account, every file.
 */
type StoredObject = { bytes: Buffer; type: string };
async function fileServer() {
  const objects = new Map<string, StoredObject>(), counts = { download: 0, upload: 0 }, root = "/storage/v1/object/product-images/";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const at = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname), body = Buffer.concat(chunks);
      const reply = (status: number, value: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
      if (req.method === "POST" && at === "/storage/v1/object/list/product-images") {
        const { prefix, limit, offset } = JSON.parse(body.toString()) as { prefix: string; limit: number; offset: number };
        const names = new Map<string, number | null>();
        for (const [file, object] of objects) if (file.startsWith(`${prefix}/`)) { const [name, ...rest] = file.slice(prefix.length + 1).split("/"); names.set(name!, rest.length ? null : object.bytes.length); }
        return reply(200, [...names].sort(([a], [b]) => a < b ? -1 : 1).slice(offset, offset + limit).map(([name, size]) => ({ name, id: size === null ? null : randomUUID(), metadata: size === null ? null : { size } })));
      }
      if (req.method === "DELETE" && at === "/storage/v1/object/product-images") return reply(200, (JSON.parse(body.toString()) as { prefixes: string[] }).prefixes.filter(file => objects.delete(file)).map(name => ({ name })));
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
  const { db, close } = await createMigratedSchema("recompress_photos");
  const storage = await fileServer(), passed: string[] = [];
  let disconnect = async () => {};
  try {
    const { loadSharp, makeEncoder, recompressPhotos, reducedPath } = await import("./recompress-photos.js");
    const { thumbnailPath } = await import("../services/storage-path.js");
    const { runProductImageCleanupBatch } = await import("../services/product-image-cleanup-worker.js");
    const { runAccountClosureBatch } = await import("../services/account-closure-worker.js");
    disconnect = async () => { const { prisma } = await import("../config/prisma.js"); await prisma.$disconnect(); };
    const sharp = loadSharp(), encoder = makeEncoder(sharp);
    const LIMIT = 300 * 1024, SMALL = 40 * 1024;

    // A photo of a phone: the pixels lie on their side, with the place where it was taken.
    const picture = async (width: number, height: number, quality: number): Promise<Buffer> => {
      const noise = randomBytes(Math.ceil(width / 4) * Math.ceil(height / 4) * 3);
      return (sharp as unknown as (input: Buffer, options: object) => ReturnType<typeof sharp>)(noise, { raw: { width: Math.ceil(width / 4), height: Math.ceil(height / 4), channels: 3 } })
        .resize(width, height).withExif({ IFD0: { Model: "TELEFONO-PRIVADO" } }).withMetadata({ orientation: 6 }).jpeg({ quality }).toBuffer();
    };
    const heavy = await picture(3200, 2400, 92), light = await picture(800, 600, 60);
    const drawing: Buffer = await (sharp as unknown as (input: Buffer, options: object) => ReturnType<typeof sharp>)(randomBytes(900 * 900 * 4), { raw: { width: 900, height: 900, channels: 4 } }).png().toBuffer();
    assert.ok(heavy.length > 1024 * 1024 && light.length < LIMIT && drawing.length > LIMIT, `${heavy.length} ${light.length} ${drawing.length}`);
    assert.ok(heavy.includes("TELEFONO-PRIVADO"));

    const account = async () => {
      const owner = (await db.user.create({ data: { email: `${randomUUID()}@catalogo-test.invalid`, name: "Dueña" } })).id;
      const product = (await db.inventoryProduct.create({ data: { ownerId: owner, name: "Funda" } })).id;
      const item = (await db.inventoryItem.create({ data: { userId: owner, productId: product, name: "Funda", sku: "F-1", stock: 1 } })).id;
      const catalog = (await db.catalog.create({ data: { userId: owner, name: "Tienda", slug: `t-${owner}` } })).id;
      return { owner, product, item, catalog };
    };
    const a = await account(), b = await account();
    const put = (file: string, bytes: Buffer, type = "image/jpeg") => { storage.objects.set(file, { bytes, type }); return file; };
    const shared = put(`${a.owner}/inventory/products/${a.product}/${randomUUID()}.jpeg`, heavy);
    await db.inventoryProductImage.create({ data: { ownerId: a.owner, productId: a.product, storagePath: shared, isPrimary: true } });
    await db.inventoryItemImage.create({ data: { inventoryItemId: a.item, storagePath: shared, isPrimary: true } });
    const variant = put(`${a.owner}/inventory/${a.item}/${randomUUID()}.jpeg`, heavy);
    await db.inventoryItemImage.create({ data: { inventoryItemId: a.item, storagePath: variant, position: 1 } });
    const small = put(`${a.owner}/inventory/${a.item}/${randomUUID()}.jpeg`, light);
    await db.inventoryItemImage.create({ data: { inventoryItemId: a.item, storagePath: small, position: 2 } });
    const ready = put(`${a.owner}/inventory/${a.item}/${randomUUID()}.jpeg`, light); put(thumbnailPath(ready)!, light.subarray(0, 900));
    await db.inventoryItemImage.create({ data: { inventoryItemId: a.item, storagePath: ready, position: 3 } });
    const gone = `${a.owner}/inventory/${a.item}/${randomUUID()}.jpeg`;
    await db.inventoryItemImage.create({ data: { inventoryItemId: a.item, storagePath: gone, position: 4 } });
    const banner = put(`${a.catalog}/banners/${randomUUID()}.jpeg`, heavy);
    await db.catalogBanner.create({ data: { catalogId: a.catalog, imagePath: banner, title: "Promoción", linkType: "PRODUCT", linkValue: a.product } });
    const logo = put(`${a.owner}/business/${randomUUID()}.png`, drawing, "image/png");
    await db.businessProfile.create({ data: { ownerId: a.owner, businessName: "Tienda", logoUrl: logo } });
    await db.catalog.update({ where: { id: a.catalog }, data: { logoUrl: logo } });
    const neighbor = put(`${b.owner}/inventory/products/${b.product}/${randomUUID()}.jpeg`, heavy);
    await db.inventoryProductImage.create({ data: { ownerId: b.owner, productId: b.product, storagePath: neighbor, isPrimary: true } });
    const rows = async () => JSON.stringify([await db.inventoryItemImage.findMany({ orderBy: { id: "asc" } }), await db.inventoryProductImage.findMany({ orderBy: { id: "asc" } }), await db.catalogBanner.findMany(), await db.catalog.findMany({ orderBy: { id: "asc" } }), await db.businessProfile.findMany(), await db.productImageCleanupTask.count()]);

    /** The command of the runbook, in its own process and with only what the owner writes in the terminal. */
    const command = async (args: string[], omit: string[] = []) => {
      const env: NodeJS.ProcessEnv = { DATABASE_URL: process.env.DATABASE_URL, SUPABASE_URL: storage.url, SUPABASE_SECRET_KEY: "tests-not-a-key" };
      for (const name of ["PATH", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOME"]) if (process.env[name]) env[name] = process.env[name];
      for (const name of omit) delete env[name];
      const child = spawn(process.execPath, [path.resolve(__dirname, "recompress-photos.js"), ...args], { env, windowsHide: true });
      let text = ""; child.stdout.on("data", chunk => { text += String(chunk); }); child.stderr.on("data", chunk => { text += String(chunk); });
      const [status] = await once(child, "exit") as [number];
      assert.ok(!text.includes(a.owner) && !text.includes("tests-not-a-key") && !text.includes("postgresql:"), "no account, key or URL in the output");
      return { status, text };
    };

    const without = await command(["--dry-run"], ["SUPABASE_SECRET_KEY"]);
    assert.equal(without.status, 1); assert.match(without.text, /Escribe en esta terminal: SUPABASE_SECRET_KEY/);
    assert.equal((await command(["--borrar"])).status, 1);
    passed.push("pide en la terminal lo que falta y no acepta otras opciones");

    const before = await rows(), files = storage.objects.size;
    for (const args of [["--dry-run"], []]) {
      const dry = await command(args);
      assert.equal(dry.status, 0, dry.text);
      assert.match(dry.text, /Ensayo: no se cambió nada/); assert.match(dry.text, /en la base: 8\n/); assert.match(dry.text, /Se reducirían: 5\n/);
      assert.match(dry.text, /Solo se les crearía la miniatura: 1\n/); assert.match(dry.text, /Ya estaban listas: 1\n/); assert.match(dry.text, /Sin archivo en Storage \(no se tocan\): 1\n/);
      assert.match(dry.text, /ahorro de al menos \d+,\d MB/);
    }
    assert.deepEqual([await rows(), storage.objects.size, storage.counts], [before, files, { download: 0, upload: 0 }]);
    passed.push("--dry-run (y sin opción): lista y estima el ahorro sin descargar, subir ni cambiar nada");

    // The cut: after uploading the second photo and before its row changes.
    const local = {
      sizes: async (folder: string) => new Map([...storage.objects].filter(([file]) => file.startsWith(`${folder}/`)).map(([file, object]) => [file, object.bytes.length])),
      download: async (file: string) => storage.objects.get(file)!.bytes,
      upload: async (file: string, bytes: Buffer, type: string) => { storage.objects.set(file, { bytes, type }); },
      remove: async (paths: string[]) => { for (const file of paths) storage.objects.delete(file); },
    };
    let uploads = 0;
    await assert.rejects(recompressPhotos({ database: db, files: local, encoder, log: () => {}, afterUpload: () => { if (++uploads === 2) throw new Error("CUT"); } }, true), /CUT/);
    assert.equal(await db.productImageCleanupTask.count(), 1, "only the first one is done");
    for (const file of [shared, variant, banner, logo, neighbor]) assert.ok(storage.objects.has(file), "no original is lost by a cut");
    const halfway = storage.objects.size;
    const done = await command(["--ejecutar"]);
    assert.equal(done.status, 0, done.text); assert.match(done.text, /Reducidas: 4\n/); assert.match(done.text, /Solo miniatura creada: [01]\n/); // the light one may come before the cut
    assert.ok(storage.objects.size > halfway);
    passed.push("tras un corte, la segunda ejecución termina el resto sin perder originales ni repetir lo hecho");

    const expected: Record<string, string> = {};
    for (const [file, extension] of [[shared, "webp"], [variant, "webp"], [banner, "webp"], [logo, "png"], [neighbor, "webp"]] as const) expected[file] = reducedPath(file, extension);
    const general = await db.inventoryProductImage.findFirstOrThrow({ where: { ownerId: a.owner } });
    const own = (await db.inventoryItemImage.findMany({ where: { inventoryItemId: a.item }, orderBy: { position: "asc" } })).map(row => row.storagePath);
    assert.equal(general.storagePath, expected[shared]);
    assert.deepEqual(own, [expected[shared], expected[variant], small, ready, gone], "the shared file, once; light ones keep their path");
    assert.equal((await db.catalogBanner.findFirstOrThrow()).imagePath, expected[banner]);
    assert.deepEqual([(await db.businessProfile.findFirstOrThrow()).logoUrl, (await db.catalog.findUniqueOrThrow({ where: { id: a.catalog } })).logoUrl], [expected[logo], expected[logo]]);
    for (const file of Object.values(expected)) {
      const object = storage.objects.get(file)!, thumbnail = thumbnailPath(file);
      assert.ok(object.bytes.length <= LIMIT, `${file} ${object.bytes.length}`); assert.ok(!object.bytes.includes("TELEFONO-PRIVADO"));
      const size = await sharp(object.bytes).metadata() as { width: number; height: number };
      assert.ok(Math.max(size.width, size.height) <= 1600);
      if (file === expected[variant]) assert.ok(size.height > size.width, "the orientation of the phone is in the pixels");
      if (!thumbnail) continue;
      const little = storage.objects.get(thumbnail)!, side = await sharp(little.bytes).metadata() as { width: number; height: number };
      assert.ok(little.bytes.length <= SMALL && Math.max(side.width, side.height) <= 400, `${thumbnail} ${little.bytes.length}`); assert.equal(little.type, object.type);
    }
    assert.ok(!storage.objects.has(`${expected[banner]!.replace(".webp", ".thumb.webp")}`), "a banner has no thumbnail");
    assert.deepEqual(storage.objects.get(small)!.bytes, light, "under 300 KB: untouched"); assert.ok(storage.objects.has(thumbnailPath(small)!));
    passed.push("cada foto queda en 300 KB o menos con su miniatura; el logo sigue en PNG; las de menos de 300 KB no se tocan");

    const after = await rows(), counts = { ...storage.counts };
    const again = await command(["--ejecutar"]);
    assert.match(again.text, /Ya estaban listas: 7\n/); assert.match(again.text, /Reducidas: 0\n/);
    assert.deepEqual([await rows(), storage.counts], [after, counts]);
    passed.push("una ejecución más no descarga, sube ni cambia nada");

    // The columns have no time zone and this PostgreSQL may not be in UTC, as the real one is.
    await db.productImageCleanupTask.updateMany({ data: { nextAttemptAt: new Date(0) } });
    let turns = 0; while (await runProductImageCleanupBatch(local, db)) assert.ok(++turns < 50);
    assert.equal(await db.productImageCleanupTask.count(), 0);
    for (const file of Object.keys(expected)) assert.ok(!storage.objects.has(file), "the original is gone");
    for (const file of Object.values(expected)) assert.ok(storage.objects.has(file));
    passed.push("la cola de la API borra las cinco originales y solo esas");

    await db.accountClosureJob.create({ data: { userId: a.owner, catalogIds: [a.catalog], phase: "PENDING", pendingPaths: [], scanQueue: [a.catalog, `${a.owner}/inventory`, `${a.owner}/business`] } });
    const closing = { list: async (prefix: string, offset: number) => {
      const names = new Map<string, boolean>();
      for (const file of storage.objects.keys()) if (file.startsWith(`${prefix}/`)) { const [name, ...rest] = file.slice(prefix.length + 1).split("/"); names.set(name!, rest.length > 0); }
      return [...names].sort(([x], [y]) => x < y ? -1 : 1).slice(offset, offset + 100).map(([name, folder]) => ({ name, folder }));
    }, remove: local.remove };
    for (turns = 0; (await db.accountClosureJob.findFirstOrThrow()).phase !== "COMPLETE"; turns++) { assert.ok(turns < 100, "closure"); await runAccountClosureBatch(closing, db); }
    assert.deepEqual([...storage.objects.keys()].sort(), [expected[neighbor]!, thumbnailPath(expected[neighbor]!)!].sort(), "only the other account keeps its files");
    passed.push("el cierre de cuenta borra también las miniaturas, y no las de otra cuenta");
    for (const line of passed) console.log(`✓ ${line}`);
    console.log(`RECOMPRESS_PHOTOS_OK ${passed.length}`);
  } finally { storage.close(); await disconnect(); await close(); }
}
void main().catch(error => { console.error(error instanceof Error ? error.stack : error); process.exitCode = 1; });
