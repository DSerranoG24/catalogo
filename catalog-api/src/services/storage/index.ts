import { randomUUID } from "node:crypto";
import { isR2FilePath, r2FileId } from "../storage-path";
import { makeR2Store, type R2Config } from "./r2";
import { makeSupabaseStore } from "./supabase";
import type { FileStore, StorageEntry } from "./types";

type Env = Record<string, string | undefined>;
export const R2_VARIABLES = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_PUBLIC_BUCKET", "R2_PRIVATE_BUCKET", "R2_PUBLIC_BASE_URL"] as const;
const local = (url: URL) => ["127.0.0.1", "localhost"].includes(url.hostname);

/** Null: R2 is not configured. `required` demands every variable. Messages name variables, never their values. */
export function r2Config(env: Env, required: boolean): R2Config | null {
  const missing = R2_VARIABLES.filter(name => !env[name]?.trim());
  if (missing.length) { if (required) throw new Error(`Faltan variables de R2: ${missing.join(", ")}`); return null; }
  const value = (name: typeof R2_VARIABLES[number]) => env[name]!.trim(), test = env.NODE_ENV !== "production";
  if (!/^[0-9a-f]{32}$/.test(value("R2_ACCOUNT_ID"))) throw new Error("R2_ACCOUNT_ID debe ser el identificador de 32 caracteres de la cuenta");
  // Customers' photos would be open to anybody.
  if (value("R2_PUBLIC_BUCKET") === value("R2_PRIVATE_BUCKET")) throw new Error("R2_PUBLIC_BUCKET y R2_PRIVATE_BUCKET deben ser buckets distintos");
  let base: URL;
  try { base = new URL(value("R2_PUBLIC_BASE_URL")); } catch { throw new Error("R2_PUBLIC_BASE_URL no es una URL válida"); }
  if ((base.protocol !== "https:" && !(test && local(base))) || base.search || base.hash || base.username) throw new Error("R2_PUBLIC_BASE_URL debe ser una URL https sin parámetros");
  let endpoint = `https://${value("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`;
  // Only the rehearsals: a simulated R2 in this same computer.
  if (test && env.R2_TEST_ENDPOINT) { if (!local(new URL(env.R2_TEST_ENDPOINT))) throw new Error("R2_TEST_ENDPOINT solo admite este equipo"); endpoint = env.R2_TEST_ENDPOINT; }
  return { endpoint, accessKeyId: value("R2_ACCESS_KEY_ID"), secretAccessKey: value("R2_SECRET_ACCESS_KEY"), publicBucket: value("R2_PUBLIC_BUCKET"), privateBucket: value("R2_PRIVATE_BUCKET"), publicBaseUrl: base.href.replace(/\/+$/, "") };
}

export type Storage = {
  provider: "supabase" | "r2";
  supabase: FileStore | null;
  r2: FileStore | null;
  /** The name (without extension) of a new file: it says where the file is. See isR2FilePath. */
  newFileId(): string;
  /** Where a file is, by its name. Null: that provider is no longer (or not yet) configured. */
  storeOf(path: string): FileStore | null;
  /** Each file from its own provider. */
  remove(paths: string[]): Promise<void>;
  /** One page of a folder through both providers: first R2 and then Supabase. A folder that is in both appears twice. */
  list(prefix: string, offset: number, limit: number): Promise<StorageEntry[]>;
};

/**
 * STORAGE_PROVIDER only decides where the NEW files go. The ones that exist are read and removed where their name says, as long as the variables
 * of that provider are there: both live together until the old photos are moved.
 */
export function createStorage(env: Env): Storage {
  const provider = env.STORAGE_PROVIDER?.trim() || "supabase";
  if (provider !== "supabase" && provider !== "r2") throw new Error("STORAGE_PROVIDER debe ser supabase o r2");
  if (provider === "supabase") {
    if (!env.SUPABASE_URL) throw new Error("SUPABASE_URL no está configurado");
    if (!env.SUPABASE_SECRET_KEY) throw new Error("SUPABASE_SECRET_KEY no está configurado");
  }
  const config = r2Config(env, provider === "r2");
  const r2 = config && makeR2Store(config), supabase = env.SUPABASE_URL && env.SUPABASE_SECRET_KEY ? makeSupabaseStore({ url: env.SUPABASE_URL, key: env.SUPABASE_SECRET_KEY }) : null;
  return {
    provider, supabase, r2,
    newFileId: () => provider === "r2" ? r2FileId(randomUUID()) : randomUUID(),
    storeOf: path => isR2FilePath(path) ? r2 : supabase,
    async remove(paths) {
      const inR2 = paths.filter(isR2FilePath), inSupabase = paths.filter(path => !isR2FilePath(path));
      // A file that nobody can remove stays in the queue: it is never given up as removed.
      if ((inR2.length && !r2) || (inSupabase.length && !supabase)) throw new Error("STORAGE_NOT_CONFIGURED");
      await Promise.all([inR2.length ? r2!.delete(inR2) : null, inSupabase.length ? supabase!.delete(inSupabase) : null]);
    },
    async list(prefix, offset, limit) {
      const first = r2 ? await r2.list(prefix, 0, Number.MAX_SAFE_INTEGER) : [], page = first.slice(offset, offset + limit);
      if (page.length === limit || !supabase) return page;
      return [...page, ...await supabase.list(prefix, Math.max(0, offset - first.length), limit - page.length)];
    },
  };
}
export type { FileStore, StorageEntry } from "./types";
export { StorageError } from "./types";
