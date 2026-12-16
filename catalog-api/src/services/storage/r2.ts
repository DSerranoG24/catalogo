import { isPrivateFilePath, isR2FilePath, isWrittenFilePath } from "../storage-path";
import { encodeKey, presignedQuery, queryString, sha256, signedHeaders, type S3Credentials } from "./s3-signature";
import { StorageError, type FileStore, type StorageEntry } from "./types";

export type R2Config = { endpoint: string; accessKeyId: string; secretAccessKey: string; publicBucket: string; privateBucket: string; publicBaseUrl: string };
const TIMEOUT_MS = 20_000, ATTEMPTS = 3, PARALLEL = 10;
/** The name of a public file never changes its content, so the browser and Cloudflare may keep it for a year. */
const PUBLIC_CACHE = "public, max-age=31536000, immutable", PRIVATE_CACHE = "private, no-store";

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: "\"", apos: "'", amp: "&" };
const xmlText = (xml: string) => xml.replace(/&(lt|gt|quot|apos|amp);/g, (_, name: string) => ENTITIES[name]!);
const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map(match => match[1]!);
const tag = (xml: string, name: string) => { const found = tags(xml, name)[0]; return found === undefined ? null : xmlText(found); };

/**
 * Cloudflare R2 with its S3 API. Two buckets: the public one is open to anybody by its URL, so a file goes there only if its folder is one of
 * the public ones; what has data of customers (and anything unknown) belongs to the private one.
 */
export function makeR2Store(config: R2Config, transport: typeof fetch = fetch, now: () => Date = () => new Date()): FileStore {
  const endpoint = new URL(config.endpoint), credentials: S3Credentials = { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: "auto" };
  const isPublic = (path: string) => isWrittenFilePath(path) && !isPrivateFilePath(path);
  const keyPath = (path: string) => `/${isPublic(path) ? config.publicBucket : config.privateBucket}/${encodeKey(path)}`;

  /** Network failures, 429 and 5xx are tried again: every operation here can be repeated. */
  async function send(method: string, path: string, options: { query?: Record<string, string>; headers?: Record<string, string>; body?: Buffer } = {}) {
    const query = options.query ?? {}, search = queryString(query), payloadHash = sha256(options.body ?? "");
    for (let attempt = 1; ; attempt++) {
      let response: Response | null = null;
      try {
        response = await transport(`${endpoint.origin}${path}${search ? `?${search}` : ""}`, {
          method, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), ...(options.body ? { body: new Uint8Array(options.body) } : {}),
          headers: signedHeaders({ method, host: endpoint.host, path, query, headers: options.headers, payloadHash }, credentials, now()),
        });
      } catch { /* Network: no detail leaves here. */ }
      if (response && response.status !== 429 && response.status < 500) return response;
      await response?.body?.cancel();
      if (attempt === ATTEMPTS) throw new StorageError("STORAGE_UNAVAILABLE", response?.status ?? null);
      await new Promise(resolve => setTimeout(resolve, 200 * 4 ** (attempt - 1)));
    }
  }
  async function refuse(response: Response, code: string): Promise<never> { await response.body?.cancel(); throw new StorageError(code, response.status); }

  /** A whole folder of one bucket. R2 has no offsets, and the folders of this API are small. */
  async function folder(bucket: string, prefix: string) {
    const root = prefix ? `${prefix}/` : "", entries = new Map<string, StorageEntry>();
    let token: string | null = null;
    do {
      const query: Record<string, string> = { "list-type": "2", delimiter: "/", "max-keys": "1000", ...(root ? { prefix: root } : {}), ...(token ? { "continuation-token": token } : {}) };
      const response: Response = await send("GET", `/${bucket}`, { query });
      if (!response.ok) return refuse(response, "STORAGE_LIST_FAILED");
      const xml: string = await response.text();
      for (const common of tags(xml, "CommonPrefixes")) { const name = tag(common, "Prefix")!.slice(root.length, -1); entries.set(name, { name, folder: true, createdAt: null, updatedAt: null, bytes: null }); }
      for (const file of tags(xml, "Contents")) {
        const name = tag(file, "Key")!.slice(root.length), date = tag(file, "LastModified");
        if (name) entries.set(name, { name, folder: false, createdAt: date, updatedAt: date, bytes: Number(tag(file, "Size")) });
      }
      token = tag(xml, "IsTruncated") === "true" ? tag(xml, "NextContinuationToken") : null;
    } while (token);
    return entries;
  }

  const signed = (path: string, ttl: number) => `${endpoint.origin}${keyPath(path)}?${presignedQuery({ host: endpoint.host, path: keyPath(path), ttl }, credentials, now())}`;
  return {
    async put(path, bytes, { contentType, overwrite = false }) {
      if (!isWrittenFilePath(path) || !isR2FilePath(path)) throw new StorageError("INVALID_STORAGE_PATH");
      const response = await send("PUT", keyPath(path), { body: bytes, headers: { "content-type": contentType, "cache-control": isPublic(path) ? PUBLIC_CACHE : PRIVATE_CACHE, ...(overwrite ? {} : { "if-none-match": "*" }) } });
      // 412: a repeated attempt whose first one did arrive. The name is new in every upload, so it can only be this file.
      if (!response.ok && response.status !== 412) await refuse(response, "STORAGE_UPLOAD_FAILED");
      await response.body?.cancel();
    },
    async get(path, maxBytes) {
      const response = await send("GET", keyPath(path));
      if (!response.ok || Number(response.headers.get("content-length")) > maxBytes) { await response.body?.cancel(); return null; }
      const bytes = Buffer.from(await response.arrayBuffer());
      return bytes.length > maxBytes ? null : bytes;
    },
    async delete(paths) {
      const queue = [...new Set(paths)];
      await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
        for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
          const response = await send("DELETE", keyPath(path));
          if (!response.ok && response.status !== 404) await refuse(response, "STORAGE_REMOVE_FAILED");
          await response.body?.cancel();
        }
      }));
    },
    async exists(path) {
      const response = await send("HEAD", keyPath(path));
      if (response.status === 404) return null;
      if (!response.ok) return refuse(response, "STORAGE_READ_FAILED");
      return { bytes: Number(response.headers.get("content-length") ?? 0) };
    },
    publicUrl: path => isPublic(path) ? `${config.publicBaseUrl}/${encodeKey(path)}` : null,
    signedUrl: async (path, ttl) => signed(path, ttl),
    signedUrls: async (paths, ttl) => new Map(paths.map(path => [path, signed(path, ttl)])),
    async list(prefix, offset, limit) {
      const [open, hidden] = await Promise.all([folder(config.publicBucket, prefix), folder(config.privateBucket, prefix)]);
      return [...new Map([...open, ...hidden]).values()].sort((a, b) => a.name < b.name ? -1 : 1).slice(offset, offset + limit);
    },
  };
}
