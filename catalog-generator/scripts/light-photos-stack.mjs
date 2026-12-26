import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";
import { apiProcessArgs } from "./api-process.mjs";
import { devToolsPort, refuseDownloads } from "./browser-port.mjs";

// P-1 (docs/product-photos.md): the real panel, API and PostgreSQL (local, disposable) with a simulated Storage that keeps the files in memory and
// counts what it sends. Used by verify-light-photos-browser.mjs, which measures the bytes of photos per screen and rehearses the uploads.
const root = realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
const require = createRequire(path.join(root, "package.json")), apiRoot = path.resolve(process.env.PREVIOUS_API_ROOT ?? path.join(root, "../catalog-api")), requireApi = createRequire(path.join(apiRoot, "package.json"));
// STACK_PORT (4368 by default) lets several suites run at once: each one takes that port and the next.
const BUCKET = "product-images", uiPort = Number(process.env.STACK_PORT) || 4368, apiPort = uiPort + 1;
export const base = `http://localhost:${uiPort}`;
export const sharp = require("sharp");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The Storage routes the API uses. As in Supabase, each signature carries its own time (another token each time) and a missing file is not signed. */
export async function photoStorage() {
  const objects = new Map(), served = [], state = { /** Restricted: every request fails, as Supabase does over its quota. */ down: false };
  let token = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url, "http://localhost"), at = decodeURIComponent(url.pathname), body = Buffer.concat(chunks);
      if (state.down) { res.writeHead(402, { "Content-Type": "application/json" }); return res.end('{"message":"restricted"}'); }
      const reply = (status, value) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
      const signed = file => `/object/sign/${BUCKET}/${file}?token=${Date.now()}.${++token}`, missing = "Either the object does not exist or you do not have access to it";
      if (req.method === "GET" && at.startsWith(`/storage/v1/object/sign/${BUCKET}/`)) {
        const file = at.slice(`/storage/v1/object/sign/${BUCKET}/`.length), object = objects.get(file);
        if (!object || !url.searchParams.get("token")) return reply(400, { message: missing });
        served.push({ path: file, bytes: object.bytes.length });
        res.writeHead(200, { "Content-Type": object.type, "Content-Length": object.bytes.length, "Cache-Control": object.cacheControl, "Access-Control-Allow-Origin": "*" });
        return res.end(object.bytes);
      }
      if (req.method === "POST" && at === `/storage/v1/object/sign/${BUCKET}`) return reply(200, JSON.parse(body).paths.map(file => objects.has(file) ? { path: file, signedURL: signed(file), error: null } : { path: file, signedURL: null, error: missing }));
      if (req.method === "POST" && at.startsWith(`/storage/v1/object/sign/${BUCKET}/`)) { const file = at.slice(`/storage/v1/object/sign/${BUCKET}/`.length); return objects.has(file) ? reply(200, { signedURL: signed(file) }) : reply(400, { statusCode: "404", error: "not_found", message: missing }); }
      if (req.method === "POST" && at.startsWith(`/storage/v1/object/${BUCKET}/`)) {
        const file = at.slice(`/storage/v1/object/${BUCKET}/`.length);
        if (objects.has(file)) return reply(400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" });
        objects.set(file, { bytes: body, type: req.headers["content-type"], cacheControl: req.headers["cache-control"] ?? "no-cache" });
        return reply(200, { Id: randomUUID(), Key: `${BUCKET}/${file}` });
      }
      if (req.method === "DELETE" && at === `/storage/v1/object/${BUCKET}`) return reply(200, JSON.parse(body).prefixes.filter(file => objects.delete(file)).map(name => ({ name })));
      return reply(404, { message: "UNEXPECTED_STORAGE_CALL" });
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { objects, served, state, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}

/** A synthetic photo of a phone: a lit background, an object and the grain of a sensor. About 1.2 MB as a JPEG of 4000 × 3000. */
export async function phonePhoto(hue = 210, { width = 4000, height = 3000, quality = 88, grain = 9 } = {}) {
  const scene = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 400 300"><defs><linearGradient id="a" x2="1" y2="1"><stop stop-color="hsl(${hue},45%,82%)"/><stop offset="1" stop-color="hsl(${hue},35%,55%)"/></linearGradient><linearGradient id="b" y2="1"><stop stop-color="hsl(${hue + 140},65%,50%)"/><stop offset="1" stop-color="hsl(${hue + 140},70%,28%)"/></linearGradient></defs><rect width="400" height="300" fill="url(#a)"/><rect x="140" y="30" width="120" height="240" rx="18" fill="url(#b)"/><circle cx="165" cy="58" r="13" fill="#222"/><circle cx="165" cy="90" r="13" fill="#222"/><text x="154" y="180" font-size="26" font-family="Arial" fill="#fff">FUNDA</text></svg>`);
  const noise = await sharp({ create: { width: Math.round(width / 2), height: Math.round(height / 2), channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: grain } } }).resize(width, height).png({ compressionLevel: 1 }).toBuffer();
  return sharp(scene).composite([{ input: noise, blend: "soft-light" }]).jpeg({ quality }).toBuffer();
}

/** `apiEnv`: more variables for the API, only test values (F4-4: the key of the passwords). Starts everything, calls `run` and removes what it created: its schema, its folder and its processes. */
export async function lightPhotosStack(run, { r2 = false, apiEnv = {}, production = false } = {}) {
  let folder, schema, db, backend, app, ui, chrome, socket, storage, cloud, serial = 0;
  const pending = new Map(), errors = []; let failure;
  async function poll(work, timeout = 60000, label = "") {
    const until = Date.now() + timeout; let failure;
    while (Date.now() < until) { try { failure = undefined; if (await work()) return; } catch (error) { failure = error; } await wait(75); }
    throw failure ?? new Error(`TIMEOUT ${label}`);
  }
  const command = (method, params = {}) => { const id = ++serial; return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP_TIMEOUT_${method}`)); }, 60000); pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } }); socket.send(JSON.stringify({ id, method, params })); }); };
  const evaluate = async expression => { const result = await command("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description?.split("\n")[0] ?? "EVALUATION_FAILED"); return result.result.value; };
  try {
    let raw = ""; for await (const chunk of process.stdin) { raw += String(chunk); assert.ok(raw.length < 8192); }
    const { inventoryTestTarget } = requireApi("./dist/scripts/local-migrated-schema.js"), target = await inventoryTestTarget(raw); raw = "";
    schema = `light_photos_${randomBytes(8).toString("hex")}`;
    target.search = ""; target.searchParams.set("schema", schema); target.searchParams.set("connect_timeout", "5");
    const { PrismaClient } = requireApi("@prisma/client");
    db = new PrismaClient({ datasources: { db: { url: target.toString() } }, log: [] });
    const [identity] = await db.$queryRaw`SELECT current_database() AS database, host(inet_server_addr()) AS address`;
    assert.ok(identity.database === "catalogo_test" && ["127.0.0.1", "::1"].includes(identity.address), "LOCAL_DATABASE_REQUIRED");
    await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    folder = await fs.mkdtemp(path.join(os.tmpdir(), "vitrinaya-light-photos-"));
    const prismaFolder = path.join(folder, "database"); await fs.mkdir(prismaFolder);
    await fs.cp(path.join(apiRoot, "prisma/schema.prisma"), path.join(prismaFolder, "schema.prisma"));
    await fs.cp(path.join(apiRoot, "prisma/migrations"), path.join(prismaFolder, "migrations"), { recursive: true });
    const env = Object.fromEntries(["PATH", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "ComSpec", "APPDATA", "LOCALAPPDATA"].filter(key => process.env[key]).map(key => [key, process.env[key]]));
    env.DATABASE_URL = target.toString();
    const migration = spawnSync(process.execPath, [requireApi.resolve("prisma/build/index.js"), "migrate", "deploy", "--schema", path.join(prismaFolder, "schema.prisma")], { cwd: prismaFolder, env, encoding: "utf8", timeout: 120000, windowsHide: true });
    assert.equal(migration.status, 0, "MIGRATION_DEPLOY_FAILED");
    storage = await photoStorage();
    // P-2: the simulated R2 of the API, with the variables the owner writes in Render.
    if (r2) cloud = await requireApi("./dist/scripts/local-r2-double.js").r2Double();
    const backendEnv = { ...env, NODE_ENV: "development", JWT_SECRET: randomBytes(48).toString("hex"), MAIL_MODE: "log", APP_PUBLIC_URL: base, SUPABASE_URL: storage.url, SUPABASE_SECRET_KEY: "e2e-unused-placeholder", CORS_ORIGINS: base, ...cloud?.env, ...apiEnv };
    /** A new process: its own request budget, and nothing remembered (the signed URLs either). */
    const restartApi = async () => {
      if (backend && backend.exitCode === null) { backend.kill(); await once(backend, "exit"); }
      // apiProcessArgs hides every .env file: the API only knows the variables above.
      backend = spawn(process.execPath, apiProcessArgs(apiRoot, apiPort), { cwd: folder, env: backendEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let ready = false; backend.stdout.on("data", chunk => { if (chunk.toString().includes("API_READY")) ready = true; }); backend.stderr.on("data", chunk => { if (process.env.LIGHT_PHOTOS_DEBUG) console.error(String(chunk)); });
      await poll(() => { assert.equal(backend.exitCode, null, "BACKEND_START_FAILED"); return ready; });
    };
    await restartApi();
    const frontend = path.join(folder, "frontend"); await fs.mkdir(frontend);
    for (const name of ["app", "components", "lib", "public", "package.json", "package-lock.json", "tsconfig.json", "postcss.config.mjs", "next.config.ts"]) if (existsSync(path.join(root, name))) await fs.cp(path.join(root, name), path.join(frontend, name), { recursive: true });
    await fs.symlink(path.join(root, "node_modules"), path.join(frontend, "node_modules"), "junction");
    Object.assign(process.env, { NODE_ENV: "development", CATALOG_API_URL: `http://127.0.0.1:${apiPort}/api`, NEXT_PUBLIC_CATALOG_API_URL: `http://127.0.0.1:${apiPort}/api`, NEXT_PUBLIC_GOOGLE_CLIENT_ID: "", NEXT_TELEMETRY_DISABLED: "1" });
    // M-1: what a customer downloads is the compiled page, not the one of development.
    if (production) {
      process.env.NODE_ENV = "production";
      // Compiled, the panel only speaks https with its API, and the one of the tests is local: only in this copy, that check is off.
      for (const name of ["app/api/backend/[...path]/route.ts", "lib/api.ts"]) {
        const at = path.join(frontend, name), text = await fs.readFile(at, "utf8"), check = 'process.env.NODE_ENV === "production" &&'; assert.ok(text.includes(check), name);
        await fs.writeFile(at, text.replaceAll(check, "false &&"));
      }
      const built = spawnSync(process.execPath, [require.resolve("next/dist/bin/next"), "build", "--webpack"], { cwd: frontend, env: process.env, encoding: "utf8", timeout: 300000, windowsHide: true });
      assert.equal(built.status, 0, `NEXT_BUILD_FAILED ${built.stderr?.slice(-1500)}`);
    }
    app = require("next")({ dir: frontend, dev: !production, webpack: true, hostname: "localhost", port: uiPort }); await app.prepare();
    ui = http.createServer(app.getRequestHandler()); ui.listen(uiPort, "127.0.0.1"); await once(ui, "listening");
    const executable = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync); assert.ok(executable, "CHROME_OR_EDGE_REQUIRED");
    const profile = path.join(folder, "browser-profile");
    chrome = spawn(executable, ["--headless=new", "--disable-gpu", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { windowsHide: true, stdio: "ignore" });
    const portFile = path.join(profile, "DevToolsActivePort"); await poll(() => devToolsPort(portFile));
    const tabs = await (await fetch(`http://127.0.0.1:${devToolsPort(portFile)}/json`)).json();
    socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl); await once(socket, "open");
    socket.addEventListener("message", event => {
      const value = JSON.parse(event.data);
      if (value.id) { const entry = pending.get(value.id); pending.delete(value.id); if (!entry) return; if (value.error) entry.reject(new Error(value.error.message)); else entry.resolve(value.result); }
      else if (value.method === "Runtime.exceptionThrown") errors.push(value.params.exceptionDetails.exception?.description?.split("\n")[0] ?? value.params.exceptionDetails.text);
    });
    await command("Page.enable"); await refuseDownloads(command); await command("Runtime.enable"); await command("Network.enable"); await command("DOM.enable");
    await command("Network.setBlockedURLs", { urls: ["*accounts.google.com/*", "*fonts.googleapis.com/*", "*fonts.gstatic.com/*"] });

    const viewport = (width, height = 900) => command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    const go = async (url, ready) => { await command("Page.navigate", { url: base + url }); await poll(() => evaluate(`document.readyState==='complete'&&Boolean(${ready})`), 120000, url); };
    /** A session of a new account, as the login form does it. */
    const account = { email: `e2e_${randomUUID()}@example.invalid`, password: randomBytes(24).toString("hex") };
    await viewport(1440); await go("/login", `document.querySelector('input[type=password]')`);
    const registered = await evaluate(`fetch('/api/backend/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(account))}}).then(async r=>({status:r.status,body:await r.json()}))`);
    assert.ok(registered.status < 300, `REGISTER ${JSON.stringify(registered)}`);
    let session = await evaluate(`fetch('/api/backend/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(account))}}).then(async r=>({status:r.status,body:await r.json()}))`);
    assert.equal(session.status, 200, "LOGIN"); session = session.body;
    await evaluate(`localStorage.setItem('catalogo-session',JSON.stringify({user:${JSON.stringify(session.user)}}))`);
    const owner = await db.user.findUniqueOrThrow({ where: { email: account.email } });
    const setFile = async (selector, files) => { const { root: node } = await command("DOM.getDocument"), { nodeId } = await command("DOM.querySelector", { nodeId: node.nodeId, selector }); assert.ok(nodeId, selector); await command("DOM.setFileInputFiles", { nodeId, files }); };
    const result = await run({ db, owner, storage, cloud, folder, command, evaluate, poll, wait, viewport, go, setFile, restartApi, errors, apiUrl: `http://127.0.0.1:${apiPort}/api`, requireApi });
    return result;
  } catch (error) { failure = error; throw error; } finally {
    if (socket?.readyState === WebSocket.OPEN) await command("Browser.close").catch(() => {});
    socket?.close(); if (chrome && chrome.exitCode === null) { chrome.kill(); await Promise.race([once(chrome, "exit"), wait(2000)]); }
    if (ui) { ui.closeAllConnections(); await Promise.race([new Promise(resolve => ui.close(resolve)), wait(2000)]); }
    await Promise.race([app?.close(), wait(5000)]);
    if (backend && backend.exitCode === null) { backend.kill(); await Promise.race([once(backend, "exit"), wait(2000)]); }
    await storage?.close(); cloud?.close();
    if (db && schema) await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
    await db?.$disconnect();
    if (folder && path.basename(folder).startsWith("vitrinaya-light-photos-")) {
      // The link to node_modules goes first, alone: removing the folder must never follow it.
      await fs.unlink(path.join(folder, "frontend/node_modules")).catch(() => fs.rmdir(path.join(folder, "frontend/node_modules"))).catch(() => {});
      if (!existsSync(path.join(folder, "frontend/node_modules"))) await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
    }
    // T-3: Next catches the errors nobody caught, and its watchers keep the process alive: without this, a suite that failed hangs instead of saying so.
    if (failure) { console.error(failure); process.exit(1); }
  }
}

/** An account like the owner's: 60 products with a photo each, one with 67 variants with a photo each, a logo and a banner. */
export async function seedPhotos({ db, owner, storage }, { photo, logo, banner }) {
  const price = async itemId => db.itemCommercialTerms.create({ data: { itemId, userId: owner.id, unitSalePrice: 25000n } });
  const put = async (at, kind) => { for (const [suffix, object] of Object.entries(await kind(at))) storage.objects.set(suffix ? at.replace(/(\.[a-z]+)$/, `${suffix}$1`) : at, object); };
  let n = 0;
  const reference = async (name, variants) => {
    const row = await db.inventoryProduct.create({ data: { ownerId: owner.id, name, storeHidden: false } });
    for (let i = 0; i < variants; i++) {
      const item = await db.inventoryItem.create({ data: { userId: owner.id, productId: row.id, name: variants > 1 ? `${name} · Modelo ${i + 1}` : name, sku: `FOTO-${++n}`, stock: 5, ...(variants > 1 ? { attribute1Name: "Modelo", attribute1Value: `Modelo ${i + 1}` } : {}) } });
      await price(item.id);
      if (variants > 1) { const at = `${owner.id}/inventory/${item.id}/${randomUUID()}.${photo.extension}`; await put(at, photo.files); await db.inventoryItemImage.create({ data: { inventoryItemId: item.id, storagePath: at, isPrimary: true } }); }
    }
    for (let i = 0; i < (variants > 1 ? 4 : 1); i++) { const at = `${owner.id}/inventory/products/${row.id}/${randomUUID()}.${photo.extension}`; await put(at, photo.files); await db.inventoryProductImage.create({ data: { ownerId: owner.id, productId: row.id, storagePath: at, position: i, isPrimary: i === 0 } }); }
    return row;
  };
  for (let i = 1; i < 60; i++) await reference(`Producto ${String(i).padStart(2, "0")}`, 1);
  const big = await reference("Aa Funda con 67 modelos", 67);
  const logoAt = `${owner.id}/business/${randomUUID()}.${logo.extension}`; await put(logoAt, logo.files);
  await db.businessProfile.create({ data: { ownerId: owner.id, businessName: "Tienda de prueba", whatsappPhone: "+573000000000", logoUrl: logoAt } });
  const catalog = await db.catalog.create({ data: { userId: owner.id, name: "Tienda de prueba", slug: "tienda", whatsappPhone: "+573000000000", active: true } });
  const bannerAt = `${catalog.id}/banners/${randomUUID()}.${banner.extension}`; await put(bannerAt, banner.files);
  await db.catalogBanner.create({ data: { catalogId: catalog.id, imagePath: bannerAt, title: "Promoción", linkType: "PRODUCT", linkValue: big.id } });
  return { big, catalog, photoPaths: () => [...storage.objects.keys()] };
}
