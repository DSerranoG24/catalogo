import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

/** The Supabase Storage routes the API uses: sign (one and many), list, upload and remove. */
export async function storageDouble() {
  const objects = new Set<string>();
  /** Upload time of an object. Without one it is old enough to be reviewed as an orphan. */
  const uploadedAt = new Map<string, Date>();
  const calls = { sign: 0, remove: 0 };
  /** T-4: a slow provider. Every answer waits this long. */
  const control = { delayMs: 0 };
  const bucket = "product-images";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(Buffer.from(chunk)));
    req.on("end", () => setTimeout(() => {
      const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
      const reply = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
      const json = () => JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      const signed = (file: string) => `/object/sign/${bucket}/${file}?token=test`;
      if (req.method === "POST" && path === `/storage/v1/object/sign/${bucket}`) {
        calls.sign++;
        const paths = json().paths as string[];
        return reply(200, paths.map(file => objects.has(file) ? { path: file, signedURL: signed(file), error: null } : { path: file, signedURL: null, error: "Either the object does not exist or you do not have access to it" }));
      }
      if (req.method === "POST" && path.startsWith(`/storage/v1/object/sign/${bucket}/`)) {
        calls.sign++;
        const file = path.slice(`/storage/v1/object/sign/${bucket}/`.length);
        return objects.has(file) ? reply(200, { signedURL: signed(file) }) : reply(400, { statusCode: "404", error: "not_found", message: "Object not found" });
      }
      if (req.method === "POST" && path === `/storage/v1/object/list/${bucket}`) {
        const { prefix, limit, offset } = json() as { prefix: string; limit: number; offset: number };
        const root = prefix ? `${prefix}/` : "";
        const names = new Map<string, boolean>();
        for (const file of objects) if (file.startsWith(root)) { const [name, ...rest] = file.slice(root.length).split("/"); names.set(name!, rest.length > 0); }
        return reply(200, [...names].sort(([a], [b]) => a < b ? -1 : 1).slice(offset, offset + limit).map(([name, folder]) => {
          const date = (uploadedAt.get(root + name) ?? new Date("2026-01-01T00:00:00Z")).toISOString();
          return folder ? { name, id: null, created_at: null, updated_at: null, metadata: null } : { name, id: randomUUID(), created_at: date, updated_at: date, metadata: { size: 1000 } };
        }));
      }
      if (req.method === "DELETE" && path === `/storage/v1/object/${bucket}`) {
        calls.remove++;
        const files = (json().prefixes as string[]).filter(file => objects.delete(file));
        return reply(200, files.map(name => ({ name })));
      }
      if (req.method === "POST" && path.startsWith(`/storage/v1/object/${bucket}/`)) { const file = path.slice(`/storage/v1/object/${bucket}/`.length); objects.add(file); return reply(200, { Id: randomUUID(), Key: `${bucket}/${file}` }); }
      return reply(404, { message: "UNEXPECTED_STORAGE_CALL" });
    }, control.delayMs));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert.ok(address && typeof address !== "string");
  return { objects, uploadedAt, calls, control, server, url: `http://127.0.0.1:${address.port}` };
}
