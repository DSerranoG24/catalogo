import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { PHOTO_CACHE_SECONDS } from "../services/photo-urls";
import { isStoredFilePath, thumbnailPath } from "../services/storage-path";
import { blockEnvFiles } from "../testing/local-database-guard";

/**
 * P-1 (docs/despliegue-p-1.md): reduces the photos uploaded before P-1 and gives each one its thumbnail. The owner runs it, once, with the
 * values written in the terminal: it never reads a .env file. Without --ejecutar it only lists what it would do.
 *
 * Resumable: every photo is finished before the next one, the new name comes from the old one (a second attempt writes the same file), and
 * the rows and the removal of the original go in one transaction. What is already light and has its thumbnail is not touched nor downloaded.
 */
const BUCKET = "product-images", BUDGET = 300 * 1024, THUMBNAIL_BUDGET = 40 * 1024, QUALITIES = [80, 70, 60, 50, 40];
type Kind = "photo" | "logo" | "banner";
export type FileStore = {
  sizes(folder: string): Promise<Map<string, number>>;
  download(path: string): Promise<Buffer>;
  upload(path: string, bytes: Buffer, contentType: string): Promise<void>;
  remove(paths: string[]): Promise<void>;
};
export type Encoded = { bytes: Buffer; extension: "webp" | "png" | "jpg"; type: string };
export type Encoder = {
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
    async reduce(source, kind) {
      if (kind !== "logo") return fit(source, 1600, BUDGET, "webp");
      // The PDF of a quotation only reads PNG and JPEG.
      const transparent = !(await sharp(source).stats()).isOpaque;
      return fit(source, 800, BUDGET, transparent ? "png" : "jpg");
    },
    thumbnail: (source, extension) => fit(source, 400, THUMBNAIL_BUDGET, extension === "webp" ? "webp" : extension === "png" ? "png" : "jpg"),
  };
}

/** The name of the reduced file: always the same for the same original, in the same folder and with the form of a UUID. */
export function reducedPath(original: string, extension: string) {
  const hex = createHash("sha256").update(`p-1:${original}`).digest("hex");
  const name = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  return `${original.slice(0, original.lastIndexOf("/"))}/${name}.${extension}`;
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

/** In one transaction: every row that names the original names the new file, and the original waits for the API to remove it. */
async function replace(database: PrismaClient, original: string, next: string) {
  await database.$transaction(async tx => {
    // Only the path changes (not updatedAt): nobody edited the product, the store or the business.
    const rows = await tx.$executeRaw`UPDATE "InventoryItemImage" SET "storagePath" = ${next} WHERE "storagePath" = ${original}`
      + await tx.$executeRaw`UPDATE inventory_product_images SET "storagePath" = ${next} WHERE "storagePath" = ${original}`
      + await tx.$executeRaw`UPDATE catalog_banners SET "imagePath" = ${next} WHERE "imagePath" = ${original}`
      + await tx.$executeRaw`UPDATE catalogs SET "logoUrl" = ${next} WHERE "logoUrl" = ${original}`
      + await tx.$executeRaw`UPDATE business_profiles SET "logoUrl" = ${next} WHERE "logoUrl" = ${original}`;
    if (!rows) throw new Error("PHOTO_GONE");
    await tx.productImageCleanupTask.createMany({ data: [{ path: original, bucket: BUCKET, catalogId: original.split("/")[0]! }], skipDuplicates: true });
  }, { timeout: 30_000 });
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;

export async function recompressPhotos(deps: { database: PrismaClient; files: FileStore; encoder: Encoder; log: (line: string) => void; afterUpload?: () => void }, apply: boolean) {
  const { database, files, encoder, log } = deps;
  const photos = await storedPhotos(database), folders = new Map<string, Map<string, number>>();
  const result = { photos: photos.size, ready: 0, reduced: 0, thumbnails: 0, missing: 0, unknown: 0, failed: 0, bytesBefore: 0, bytesAfter: 0, download: 0 };
  let turn = 0;
  for (const [original, kind] of photos) {
    turn++;
    // The folder and the start of the name are enough to find it: no account, product or business is named.
    const label = `[${turn}/${photos.size}] ${original.split("/").at(-1)}`;
    if (!isStoredFilePath(original)) { result.unknown++; log(`${label}: ruta antigua que no se reconoce, no se toca.`); continue; }
    const folder = original.slice(0, original.lastIndexOf("/")), thumbnail = thumbnailPath(original);
    try {
      if (!folders.has(folder)) folders.set(folder, await files.sizes(folder));
      const sizes = folders.get(folder)!, size = sizes.get(original);
      if (size === undefined) { result.missing++; log(`${label}: el archivo no está en Storage, no se toca.`); continue; }
      const hasThumbnail = !thumbnail || sizes.has(thumbnail);
      result.bytesBefore += size;
      if (hasThumbnail && (size <= BUDGET || thumbnail)) { result.ready++; result.bytesAfter += size; continue; }
      result.download += size;
      const heavy = size > BUDGET;
      if (!apply) {
        if (heavy) { result.reduced++; result.bytesAfter += BUDGET; log(`${label}: ${kb(size)} → menos de 300 KB${thumbnail ? " y miniatura" : ""}`); }
        else { result.thumbnails++; result.bytesAfter += size; log(`${label}: ${kb(size)}, no se toca; se le crea la miniatura`); }
        continue;
      }
      const source = await files.download(original), reduced = heavy ? await encoder.reduce(source, kind) : null;
      if (reduced && reduced.bytes.length < size) {
        const next = reducedPath(original, reduced.extension), nextThumbnail = thumbnailPath(next);
        if (nextThumbnail) await files.upload(nextThumbnail, (await encoder.thumbnail(source, reduced.extension)).bytes, reduced.type);
        await files.upload(next, reduced.bytes, reduced.type);
        deps.afterUpload?.();
        try { await replace(database, original, next); }
        catch (error) {
          // Deleted from the panel in the meantime: what was just uploaded leaves too.
          if (error instanceof Error && error.message === "PHOTO_GONE") { await files.remove(nextThumbnail ? [next, nextThumbnail] : [next]); result.bytesBefore -= size; log(`${label}: la borraron mientras tanto.`); continue; }
          throw error;
        }
        result.reduced++; result.bytesAfter += reduced.bytes.length; log(`${label}: ${kb(size)} → ${kb(reduced.bytes.length)}`);
      } else {
        if (thumbnail) {
          const extension = original.split(".").at(-1)!.toLowerCase(), small = await encoder.thumbnail(source, extension);
          await files.upload(thumbnail, small.bytes, small.type);
        }
        result.thumbnails++; result.bytesAfter += size; log(`${label}: ${kb(size)}, sin cambios; miniatura creada`);
      }
    } catch (error) {
      // Simulated cut of the rehearsal.
      if (error instanceof Error && error.message === "CUT") throw error;
      result.failed++; log(`${label}: no se pudo. Queda como estaba; vuelve a ejecutar el script para reintentarla.`);
    }
  }
  return result;
}

export function summary(result: Awaited<ReturnType<typeof recompressPhotos>>, apply: boolean) {
  const saved = Math.max(0, result.bytesBefore - result.bytesAfter);
  return [
    "",
    apply ? "Resultado" : "Ensayo: no se cambió nada",
    `  Fotos, logos y banners en la base: ${result.photos}`,
    `  Ya estaban listas: ${result.ready}`,
    `  ${apply ? "Reducidas" : "Se reducirían"}: ${result.reduced}`,
    `  ${apply ? "Solo miniatura creada" : "Solo se les crearía la miniatura"}: ${result.thumbnails}`,
    ...(result.missing ? [`  Sin archivo en Storage (no se tocan): ${result.missing}`] : []),
    ...(result.unknown ? [`  Con una ruta que no se reconoce (no se tocan): ${result.unknown}`] : []),
    ...(result.failed ? [`  Fallaron: ${result.failed}. Vuelve a ejecutar el mismo comando; si fallan todas, revisa SUPABASE_URL, la clave y que Supabase ya haya levantado la restricción.`] : []),
    `  Peso total: ${mb(result.bytesBefore)} → ${apply ? "" : "como máximo "}${mb(result.bytesAfter)} (ahorro ${apply ? "" : "de al menos "}${mb(saved)})`,
    `  Egress que ${apply ? "gastó" : "gastaría"} esta ejecución: unos ${mb(result.download)}`,
    ...(apply && result.reduced ? ["  La API borra las originales en segundo plano, hasta diez cada 30 segundos."] : []),
    ...(!apply ? ["", "Para hacerlo de verdad: el mismo comando con --ejecutar en lugar de --dry-run."] : []),
  ].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0] && !["--dry-run", "--ejecutar"].includes(args[0]))) throw new Error("Uso: --dry-run (solo muestra lo que haría) o --ejecutar.");
  const apply = args[0] === "--ejecutar";
  // Before Prisma, which would load a .env file by itself.
  blockEnvFiles();
  const missing = ["DATABASE_URL", "SUPABASE_URL", "SUPABASE_SECRET_KEY"].filter(name => !process.env[name]);
  if (missing.length) throw new Error(`Escribe en esta terminal: ${missing.join(", ")} (docs/despliegue-p-1.md). El script no lee archivos .env.`);
  const encoder = makeEncoder(loadSharp());
  const { PrismaClient } = await import("@prisma/client"), { createClient } = await import("@supabase/supabase-js");
  const database = new PrismaClient({ log: [] });
  const bucket = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }).storage.from(BUCKET);
  const files: FileStore = {
    async sizes(folder) {
      const sizes = new Map<string, number>();
      for (let offset = 0; ; offset += 100) {
        const { data, error } = await bucket.list(folder, { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
        if (error) throw new Error("STORAGE_LIST_FAILED");
        for (const entry of data) if (entry.id !== null && typeof entry.metadata?.size === "number") sizes.set(`${folder}/${entry.name}`, entry.metadata.size);
        if (data.length < 100) return sizes;
      }
    },
    async download(file) { const { data, error } = await bucket.download(file); if (error) throw new Error("STORAGE_DOWNLOAD_FAILED"); return Buffer.from(await data.arrayBuffer()); },
    async upload(file, bytes, contentType) { const { error } = await bucket.upload(file, bytes, { contentType, upsert: true, cacheControl: PHOTO_CACHE_SECONDS }); if (error) throw new Error("STORAGE_UPLOAD_FAILED"); },
    async remove(paths) { const { error } = await bucket.remove(paths); if (error) throw new Error("STORAGE_REMOVE_FAILED"); },
  };
  try {
    const result = await recompressPhotos({ database, files, encoder, log: line => console.log(line) }, apply);
    console.log(summary(result, apply));
    if (result.failed) process.exitCode = 2;
  } catch { throw new Error("No se pudo leer la base de datos. Revisa DATABASE_URL y la conexión. Lo que ya se hizo queda hecho; puedes volver a ejecutar el script."); }
  finally { await database.$disconnect(); }
}

if (require.main === module) void main().catch(error => { console.error(error instanceof Error ? error.message : "El script falló."); process.exitCode = 1; });
