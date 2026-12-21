import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { createStorage, R2_VARIABLES, type FileStore } from "../services/storage";
import { isR2FilePath, isStoredFilePath, originalPath, r2FileId, thumbnailPath, withThumbnails } from "../services/storage-path";
import { blockEnvFiles } from "../testing/local-database-guard";

/**
 * P-2 (docs/despliegue-p-2.md): moves the photos of Supabase to R2. What P-1 would have reduced is reduced on the way, with its thumbnail. The
 * owner runs it with the values written in the terminal: it never reads a .env file. Without --ejecutar it only lists what it would do.
 *
 * Resumable: every photo is finished before the next one, and the name in R2 comes from the old one, so a copy already made is not made again. The
 * rows change only after R2 confirms both files. It never removes anything from Supabase: that is --delete-source, apart and later.
 *
 * P-3: --ejecutar writes the old and the new path of every photo in a file of a folder the owner chooses (--registro), outside the repository,
 * before its rows change; --deshacer uses it to point the rows to Supabase again while the originals are there. --delete-source asks for «BORRAR».
 */
const BUDGET = 300 * 1024, THUMBNAIL_BUDGET = 40 * 1024, QUALITIES = [80, 70, 60, 50, 40], MAX_SOURCE = 25 * 1024 * 1024;
const EXTENSIONS = ["webp", "png", "jpg", "jpeg"], typeOf = (extension: string) => extension === "jpg" ? "image/jpeg" : `image/${extension}`;
type Kind = "photo" | "logo" | "banner";
export type Encoded = { bytes: Buffer; extension: "webp" | "png" | "jpg"; type: string };
export type Encoder = {
  hasMetadata(source: Buffer): Promise<boolean>;
  reduce(source: Buffer, kind: Kind): Promise<Encoded>;
  thumbnail(source: Buffer, extension: string): Promise<Encoded>;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- sharp belongs to the panel (Next installs it): the API has no types for it.
type Sharp = (input: Buffer) => any;

/** sharp comes from the panel: the API does not need it to run, and P-1 adds no dependency. */
export function loadSharp(): Sharp {
  try { return createRequire(path.resolve(__dirname, "../../../catalog-generator/package.json"))("sharp") as Sharp; }
  catch { throw new Error("Falta sharp. Ejecuta «npm.cmd ci» en la carpeta catalog-generator y vuelve a intentarlo."); }
}

export function makeEncoder(sharp: Sharp): Encoder {
  // rotate(): the orientation the phone wrote goes into the pixels. The rest of the metadata (place, date, model) is not copied.
  const write = async (source: Buffer, side: number, extension: Encoded["extension"], quality: number): Promise<Buffer> => {
    const image = sharp(source).rotate().resize({ width: side, height: side, fit: "inside", withoutEnlargement: true });
    if (extension === "webp") return image.webp({ quality }).toBuffer();
    if (extension === "png") return image.png({ compressionLevel: 9 }).toBuffer();
    return image.flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true }).toBuffer();
  };
  /** Less quality first, then smaller, until it fits: the same steps as the panel (lib/photo-compress.mjs). */
  const fit = async (source: Buffer, side: number, budget: number, extension: Encoded["extension"]): Promise<Encoded> => {
    const type = extension === "jpg" ? "image/jpeg" : `image/${extension}`;
    for (let limit = side, smallest: Buffer | null = null; ; limit = Math.round(limit * 0.8)) {
      for (const quality of extension === "png" ? [0] : limit === side ? QUALITIES : QUALITIES.slice(-1)) {
        const bytes = await write(source, limit, extension, quality);
        if (!smallest || bytes.length < smallest.length) smallest = bytes;
        if (smallest.length <= budget) return { bytes: smallest, extension, type };
      }
      if (limit * 0.8 < 64) return { bytes: smallest!, extension, type };
    }
  };
  return {
    async hasMetadata(source) { const { exif, xmp, iptc } = await sharp(source).metadata(); return Boolean(exif || xmp || iptc); },
    async reduce(source, kind) {
      if (kind !== "logo") return fit(source, 1600, BUDGET, "webp");
      // The PDF of a quotation only reads PNG and JPEG.
      const transparent = !(await sharp(source).stats()).isOpaque;
      return fit(source, 800, BUDGET, transparent ? "png" : "jpg");
    },
    thumbnail: (source, extension) => fit(source, 400, THUMBNAIL_BUDGET, extension === "webp" ? "webp" : extension === "png" ? "png" : "jpg"),
  };
}

/** The name in R2: always the same for the same original, in the same folder. */
export function migratedPath(original: string, extension: string) {
  const hex = createHash("sha256").update(`p-2:${original}`).digest("hex");
  return `${original.slice(0, original.lastIndexOf("/"))}/${r2FileId(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`)}.${extension}`;
}

/** Every file a row names, with what it is. A file used as a logo stays PNG or JPEG even if a photo shares it. */
async function storedPhotos(database: PrismaClient) {
  const kinds = new Map<string, Kind>();
  const logo = { where: { logoUrl: { not: null } }, select: { logoUrl: true } } as const;
  for (const row of await database.inventoryItemImage.findMany({ select: { storagePath: true } })) kinds.set(row.storagePath, "photo");
  for (const row of await database.inventoryProductImage.findMany({ select: { storagePath: true } })) kinds.set(row.storagePath, "photo");
  for (const row of await database.catalogBanner.findMany({ select: { imagePath: true } })) kinds.set(row.imagePath, "banner");
  for (const row of [...await database.catalog.findMany(logo), ...await database.businessProfile.findMany(logo)]) kinds.set(row.logoUrl!, "logo");
  return new Map([...kinds].sort(([a], [b]) => a < b ? -1 : 1));
}

/** In one transaction: every row that names the original names the file in R2. Nothing is queued for removal: Supabase keeps its copy. */
async function point(database: PrismaClient, original: string, next: string) {
  await database.$transaction(async tx => {
    // Only the path changes (not updatedAt): nobody edited the product, the store or the business.
    const rows = await tx.$executeRaw`UPDATE "InventoryItemImage" SET "storagePath" = ${next} WHERE "storagePath" = ${original}`
      + await tx.$executeRaw`UPDATE inventory_product_images SET "storagePath" = ${next} WHERE "storagePath" = ${original}`
      + await tx.$executeRaw`UPDATE catalog_banners SET "imagePath" = ${next} WHERE "imagePath" = ${original}`
      + await tx.$executeRaw`UPDATE catalogs SET "logoUrl" = ${next} WHERE "logoUrl" = ${original}`
      + await tx.$executeRaw`UPDATE business_profiles SET "logoUrl" = ${next} WHERE "logoUrl" = ${original}`;
    if (!rows) throw new Error("PHOTO_GONE");
  }, { timeout: 30_000 });
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;
/** The start of a name is enough to find it: no account, product or business is named. */
const nameOf = (file: string) => file.split("/").at(-1);

/** P-3: one line per photo, `{"antigua","nueva","hora"}`. Only paths (identifiers), never names, prices or keys. */
export const ROUTES_FILE = "rutas-fotos-r2.jsonl";
export type Route = { antigua: string; nueva: string };
/** Inside a git working tree the file could end up in a commit. */
function insideRepository(folder: string) {
  for (let at = folder; ; at = path.dirname(at)) { if (fs.existsSync(path.join(at, ".git"))) return true; if (path.dirname(at) === at) return false; }
}
/** The folder of the file of routes, created if it is not there. */
export function routesFolder(given: string, create: boolean) {
  const folder = path.resolve(given);
  if (insideRepository(folder)) throw new Error("La carpeta de --registro está dentro de un repositorio: elige una fuera, por ejemplo C:\\Respaldos\\vitrinaya\\fotos.");
  if (create) fs.mkdirSync(folder, { recursive: true });
  else if (!fs.existsSync(path.join(folder, ROUTES_FILE))) throw new Error(`No está ${ROUTES_FILE} en la carpeta de --registro: es la misma que usaste con --ejecutar.`);
  return path.join(folder, ROUTES_FILE);
}
/** Each line is written whole and on disk before the rows change. */
export function routeRecorder(file: string) {
  return (route: Route) => { const handle = fs.openSync(file, "a"); try { fs.writeSync(handle, `${JSON.stringify({ ...route, hora: new Date().toISOString() })}\n`); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } };
}
export function readRoutes(file: string): Route[] {
  const routes = new Map<string, Route>();
  for (const [index, line] of fs.readFileSync(file, "utf8").split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let value: unknown; try { value = JSON.parse(line); } catch { value = null; }
    const route = value as Partial<Route> | null;
    // A cut write leaves only its last line incomplete: what it named was not pointed yet.
    if (!route || typeof route.antigua !== "string" || typeof route.nueva !== "string" || !isStoredFilePath(route.antigua) || isR2FilePath(route.antigua) || !isR2FilePath(route.nueva)) { console.log(`Línea ${index + 1} del registro ilegible: se ignora.`); continue; }
    routes.set(route.nueva, { antigua: route.antigua, nueva: route.nueva });
  }
  return [...routes.values()];
}

export type Deps = { database: PrismaClient; source: FileStore; target: FileStore; encoder: Encoder; log: (line: string) => void; /** The rehearsal cuts here. */ afterCopy?: () => void; /** P-3: before the rows change. */ record?: (route: Route) => void };

/** The files of a folder of Supabase with their sizes. */
async function sizesOf(source: FileStore, folder: string) {
  const sizes = new Map<string, number>();
  for (let offset = 0; ; offset += 100) {
    const page = await source.list(folder, offset, 100);
    for (const entry of page) if (!entry.folder) sizes.set(`${folder}/${entry.name}`, entry.bytes ?? 0);
    if (page.length < 100) return sizes;
  }
}

/** The photo and its thumbnail, both in R2 and with the bytes that were sent. */
async function copied(target: FileStore, next: string, bytes?: { image: number; thumbnail: number }) {
  const thumbnail = thumbnailPath(next), image = await target.exists(next), small = thumbnail ? await target.exists(thumbnail) : { bytes: 1 };
  if (!image?.bytes || !small?.bytes) return null;
  return bytes && (image.bytes !== bytes.image || (thumbnail && small.bytes !== bytes.thumbnail)) ? null : image;
}

export async function migratePhotos({ database, source, target, encoder, log, afterCopy, record }: Deps, apply: boolean) {
  const photos = await storedPhotos(database), folders = new Map<string, Map<string, number>>();
  const result = { photos: photos.size, ready: 0, reduced: 0, copied: 0, resumed: 0, missing: 0, unknown: 0, failed: 0, bytesBefore: 0, bytesAfter: 0, download: 0 };
  let turn = 0;
  for (const [original, kind] of photos) {
    const label = `[${++turn}/${photos.size}] ${nameOf(original)}`;
    if (!isStoredFilePath(original)) { result.unknown++; log(`${label}: ruta antigua que no se reconoce, no se toca.`); continue; }
    if (isR2FilePath(original)) { result.ready++; continue; }
    const folder = original.slice(0, original.lastIndexOf("/"));
    try {
      // A copy of an execution that was cut before its rows changed: it is not downloaded again.
      let next = null as string | null, size = 0;
      for (const extension of EXTENSIONS) { const found = await copied(target, migratedPath(original, extension)); if (found) { next = migratedPath(original, extension); size = found.bytes; break; } }
      if (next) {
        result.resumed++;
        if (!apply) { log(`${label}: ya está copiada en R2; falta apuntarla`); continue; }
      } else {
        if (!folders.has(folder)) folders.set(folder, await sizesOf(source, folder));
        const before = folders.get(folder)!.get(original);
        if (before === undefined) { result.missing++; log(`${label}: el archivo no está en Supabase, no se toca.`); continue; }
        result.bytesBefore += before; result.download += before;
        if (!apply) {
          if (before > BUDGET) { result.reduced++; result.bytesAfter += BUDGET; log(`${label}: ${kb(before)} → menos de 300 KB, a R2`); }
          else { result.copied++; result.bytesAfter += before; log(`${label}: ${kb(before)}, se copia a R2`); }
          continue;
        }
        const bytes = await source.get(original, MAX_SOURCE);
        if (!bytes) throw new Error("DOWNLOAD");
        const extension = original.split(".").at(-1)!.toLowerCase();
        // Light files are copied as they are, unless they carry what the camera wrote (place, date, model): from now on anybody can open them.
        const reduced = bytes.length > BUDGET || await encoder.hasMetadata(bytes) ? await encoder.reduce(bytes, kind) : null;
        const image = reduced ?? { bytes, extension: extension as Encoded["extension"], type: typeOf(extension) };
        next = migratedPath(original, image.extension); size = image.bytes.length;
        const thumbnail = thumbnailPath(next), small = thumbnail ? await encoder.thumbnail(bytes, image.extension) : null;
        if (thumbnail) await target.put(thumbnail, small!.bytes, { contentType: small!.type, overwrite: true });
        await target.put(next, image.bytes, { contentType: image.type, overwrite: true });
        // Nothing points to a file that R2 has not confirmed.
        if (!await copied(target, next, { image: size, thumbnail: small?.bytes.length ?? 0 })) throw new Error("NOT_VERIFIED");
        if (bytes.length > BUDGET) result.reduced++; else result.copied++;
        result.bytesAfter += size;
      }
      afterCopy?.();
      record?.({ antigua: original, nueva: next });
      try { await point(database, original, next); log(`${label}: en R2 (${kb(size)})`); }
      catch (error) {
        if (!(error instanceof Error && error.message === "PHOTO_GONE")) throw error;
        // Deleted from the panel in the meantime: its copy leaves too.
        await target.delete(withThumbnails([next])); log(`${label}: la borraron mientras tanto; se quitó su copia.`);
      }
    } catch (error) {
      if (error instanceof Error && error.message === "CUT") throw error;
      result.failed++; log(`${label}: no se pudo. Sigue en Supabase; vuelve a ejecutar el script para reintentarla.`);
    }
  }
  return result;
}

/**
 * The separate step: removes from Supabase the originals whose copy in R2 is in use and has been checked again right now. It refuses if any photo
 * still depends on Supabase or is missing in R2. What nobody uses (orphans) is not touched: that is «Imágenes sin uso» in /admin.
 */
export async function deleteSources({ database, source, target, log, confirm }: Omit<Deps, "encoder" | "afterCopy" | "record"> & { /** P-3: asked once, before the first file leaves. */ confirm?: (files: number, bytes: number) => Promise<boolean> }, apply: boolean) {
  const photos = [...(await storedPhotos(database)).keys()], used = new Set(photos), blocked = { pending: 0, missing: 0, unknown: 0 };
  for (const path of photos) {
    if (!isStoredFilePath(path)) { blocked.unknown++; log(`${nameOf(path)}: ruta que no se reconoce.`); }
    else if (isR2FilePath(path)) { if (!await copied(target, path)) { blocked.missing++; log(`${nameOf(path)}: no está completa en R2.`); } }
    else if (await source.exists(path)) { blocked.pending++; log(`${nameOf(path)}: todavía está solo en Supabase.`); }
  }
  const result = { blocked, refused: blocked.pending + blocked.missing + blocked.unknown > 0, cancelled: false, files: 0, deleted: 0, kept: 0, bytes: 0 };
  if (result.refused) return result;
  const sizes = new Map<string, number>(), folders = [""];
  for (let folder = folders.shift(); folder !== undefined; folder = folders.shift()) for (let offset = 0; ; offset += 100) {
    const page = await source.list(folder, offset, 100);
    for (const entry of page) { const file = folder ? `${folder}/${entry.name}` : entry.name; if (entry.folder) folders.push(file); else sizes.set(file, entry.bytes ?? 0); }
    if (page.length < 100) break;
  }
  result.files = sizes.size;
  const removable = [...sizes.keys()].filter(file => { const original = originalPath(file); return isStoredFilePath(original) && !isR2FilePath(original) && !used.has(original) && EXTENSIONS.some(extension => used.has(migratedPath(original, extension))); });
  result.kept = sizes.size - removable.length; result.bytes = removable.reduce((sum, file) => sum + sizes.get(file)!, 0);
  if (apply && removable.length && confirm && !await confirm(removable.length, result.bytes)) { result.cancelled = true; return result; }
  if (apply) for (let start = 0; start < removable.length; start += 100) { const batch = removable.slice(start, start + 100); await source.delete(batch); result.deleted += batch.length; log(`Borrados de Supabase: ${result.deleted} de ${removable.length}`); }
  else result.deleted = removable.length;
  return result;
}

/**
 * P-3, --deshacer: every row that names a copy of the file of routes names its original again, if Supabase still has it. The copies stay in R2
 * (they are in «Imágenes sin uso»), so --ejecutar afterwards finds them and downloads nothing.
 */
export async function undoMigration({ database, source, log }: Pick<Deps, "database" | "source" | "log">, routes: Route[], apply: boolean) {
  const result = { routes: routes.length, back: 0, unused: 0, gone: 0, failed: 0 };
  for (const [index, { antigua, nueva }] of routes.entries()) {
    const label = `[${index + 1}/${routes.length}] ${nameOf(nueva)}`;
    try {
      const uses = await usesOf(database, nueva);
      if (!uses) { result.unused++; continue; }
      if (!await source.exists(antigua)) { result.gone++; log(`${label}: la original ya no está en Supabase; se queda en R2.`); continue; }
      if (apply) await point(database, nueva, antigua);
      result.back++;
    } catch (error) {
      if (error instanceof Error && error.message === "PHOTO_GONE") { result.unused++; continue; }
      result.failed++; log(`${label}: no se pudo. Vuelve a ejecutar el mismo comando.`);
    }
  }
  return result;
}
/** How many rows name a file. */
async function usesOf(database: PrismaClient, file: string) {
  const [row] = await database.$queryRaw<{ uses: bigint }[]>`SELECT
    (SELECT count(*) FROM "InventoryItemImage" WHERE "storagePath" = ${file}) + (SELECT count(*) FROM inventory_product_images WHERE "storagePath" = ${file})
    + (SELECT count(*) FROM catalog_banners WHERE "imagePath" = ${file}) + (SELECT count(*) FROM catalogs WHERE "logoUrl" = ${file})
    + (SELECT count(*) FROM business_profiles WHERE "logoUrl" = ${file}) AS uses`;
  return Number(row?.uses ?? 0);
}
export function undoSummary(result: Awaited<ReturnType<typeof undoMigration>>, apply: boolean) {
  return ["", apply ? "Resultado" : "Ensayo: no se cambió nada", `  Fotos en el registro: ${result.routes}`, `  ${apply ? "Volvieron" : "Volverían"} a la original de Supabase: ${result.back}`,
    ...(result.unused ? [`  Ya no estaban en uso (borradas o ya devueltas): ${result.unused}`] : []),
    ...(result.gone ? [`  Sin original en Supabase (se quedan en R2): ${result.gone}`] : []),
    ...(result.failed ? [`  Fallaron: ${result.failed}. Vuelve a ejecutar el mismo comando.`] : []),
    "  Las copias siguen en R2: si vuelves a ejecutar --ejecutar, no se descargan otra vez.",
    ...(!apply ? ["", "Para hacerlo de verdad: el mismo comando sin --dry-run."] : [])].join("\n");
}

/** One line typed in the terminal; empty if it is closed. */
function ask(question: string) {
  process.stdout.write(question);
  return new Promise<string>(resolve => {
    let text = "";
    const done = (line: string) => { process.stdin.off("data", data); process.stdin.off("end", end); process.stdin.pause(); resolve(line.replace(/\r$/, "").trim()); };
    const data = (chunk: string) => { text += chunk; const at = text.indexOf("\n"); if (at >= 0) done(text.slice(0, at)); };
    const end = () => done(text);
    process.stdin.setEncoding("utf8"); process.stdin.on("data", data); process.stdin.on("end", end); process.stdin.resume();
  });
}

export function summary(result: Awaited<ReturnType<typeof migratePhotos>>, apply: boolean) {
  return [
    "",
    apply ? "Resultado" : "Ensayo: no se cambió nada",
    `  Fotos, logos y banners en la base: ${result.photos}`,
    `  Ya estaban en R2: ${result.ready}`,
    `  ${apply ? "Reducidas y copiadas" : "Se reducirían y copiarían"}: ${result.reduced}`,
    `  ${apply ? "Copiadas (ya pesaban poco)" : "Se copiarían (ya pesan poco)"}: ${result.copied}`,
    ...(result.resumed ? [`  ${apply ? "Retomadas" : "Se retomarían"} de una ejecución cortada: ${result.resumed}`] : []),
    ...(result.missing ? [`  Sin archivo en Supabase (no se tocan): ${result.missing}`] : []),
    ...(result.unknown ? [`  Con una ruta que no se reconoce (no se tocan): ${result.unknown}`] : []),
    ...(result.failed ? [`  Fallaron: ${result.failed}. Vuelve a ejecutar el mismo comando; si fallan todas, revisa las variables y que Supabase ya haya levantado la restricción.`] : []),
    `  Peso: ${mb(result.bytesBefore)} → ${apply ? "" : "como máximo "}${mb(result.bytesAfter)}`,
    `  Egress de Supabase que ${apply ? "gastó" : "gastaría"} esta ejecución: unos ${mb(result.download)}`,
    "  Supabase conserva todas las originales.",
    ...(!apply ? ["", "Para hacerlo de verdad: --ejecutar --registro <carpeta> en lugar de --dry-run."] : []),
  ].join("\n");
}
export function deletionSummary(result: Awaited<ReturnType<typeof deleteSources>>, apply: boolean) {
  const { pending, missing, unknown } = result.blocked;
  if (result.cancelled) return "\nNo se borró nada: no escribiste BORRAR.";
  if (result.refused) return `\nNo se borró nada: ${pending} todavía en Supabase, ${missing} sin copia completa en R2 y ${unknown} con una ruta que no se reconoce. Ejecuta primero la migración.`;
  return ["", apply ? "Resultado" : "Ensayo: no se borró nada", `  Archivos en Supabase: ${result.files}`, `  ${apply ? "Borrados" : "Se borrarían"} (su copia de R2 está comprobada y en uso): ${result.deleted}, ${mb(result.bytes)}`,
    `  Se quedan (ninguna foto en uso viene de ellos): ${result.kept}`].join("\n");
}

const USAGE = "Uso: --dry-run (solo muestra lo que haría), --ejecutar --registro <carpeta> (copia, apunta y anota las rutas), --deshacer --registro <carpeta> (vuelve a las originales; añade --dry-run para ver antes) o --delete-source (borra las originales de Supabase; añade --dry-run para ver antes cuáles).";
/** The options, or null if they are not one of the four uses. */
export function parseArgs(args: string[]) {
  const flags: string[] = []; let folder: string | null = null;
  for (let at = 0; at < args.length; at++) {
    if (args[at] !== "--registro") { flags.push(args[at]!); continue; }
    const value = args[++at];
    if (folder !== null || !value || value.startsWith("--")) return null;
    folder = value;
  }
  const has = (name: string) => flags.includes(name), modes = ["--ejecutar", "--deshacer", "--delete-source"].filter(has);
  if (flags.some(name => !["--dry-run", ...modes].includes(name)) || new Set(flags).size !== flags.length || modes.length > 1) return null;
  const mode = (modes[0]?.slice(2) ?? "dry-run") as "ejecutar" | "deshacer" | "delete-source" | "dry-run";
  if (mode === "ejecutar" && has("--dry-run")) return null;
  // The file of routes is what makes --ejecutar reversible; --delete-source and the rehearsal do not use it.
  if ((mode === "ejecutar" || mode === "deshacer") !== (folder !== null)) return null;
  return { mode, apply: mode === "ejecutar" || ((mode === "deshacer" || mode === "delete-source") && !has("--dry-run")), folder };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options) throw new Error(USAGE);
  // Before Prisma, which would load a .env file by itself.
  blockEnvFiles();
  const missing = ["DATABASE_URL", "SUPABASE_URL", "SUPABASE_SECRET_KEY", ...R2_VARIABLES].filter(name => !process.env[name]);
  if (missing.length) throw new Error(`Escribe en esta terminal: ${missing.join(", ")} (docs/despliegue-p-2.md). El script no lee archivos .env.`);
  const { mode, apply } = options, file = options.folder === null ? null : routesFolder(options.folder, mode === "ejecutar");
  const routes = mode === "deshacer" ? readRoutes(file!) : null;
  const { supabase, r2 } = createStorage({ ...process.env, STORAGE_PROVIDER: "r2" }), log = (line: string) => console.log(line);
  const encoder = mode === "ejecutar" || mode === "dry-run" ? makeEncoder(loadSharp()) : null;
  const { PrismaClient } = await import("@prisma/client"), database = new PrismaClient({ log: [] });
  try {
    if (mode === "delete-source") {
      const confirm = async (files: number, bytes: number) => await ask(`\nSe van a borrar de Supabase ${files} archivos (${mb(bytes)}). No se pueden recuperar.\nEscribe BORRAR para seguir: `) === "BORRAR";
      const result = await deleteSources({ database, source: supabase!, target: r2!, log, confirm }, apply);
      console.log(deletionSummary(result, apply));
      if (result.refused || result.cancelled) process.exitCode = 2;
      return;
    }
    if (mode === "deshacer") {
      const result = await undoMigration({ database, source: supabase!, log }, routes!, apply);
      console.log(undoSummary(result, apply));
      if (result.gone || result.failed) process.exitCode = 2;
      return;
    }
    if (file) console.log(`Las rutas se anotan en ${file}. Guárdalo hasta borrar las originales de Supabase.`);
    const result = await migratePhotos({ database, source: supabase!, target: r2!, encoder: encoder!, log, ...(file ? { record: routeRecorder(file) } : {}) }, apply);
    console.log(summary(result, apply));
    if (result.failed) process.exitCode = 2;
  } catch { throw new Error("El script se detuvo: no respondió la base de datos, Supabase o R2, o no se pudo escribir el registro. Lo que ya se hizo queda hecho; revisa las variables y vuelve a ejecutarlo."); }
  finally { await database.$disconnect(); }
}

if (require.main === module) void main().catch(error => { console.error(error instanceof Error ? error.message : "El script falló."); process.exitCode = 1; });
