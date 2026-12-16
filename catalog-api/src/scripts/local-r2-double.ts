import { createHash, createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A simulated R2 for the rehearsals (P-2): the S3 API, which checks every signature by itself (without the code of the API), and the public URL of
 * the public bucket, as r2.dev gives it. The private bucket only answers signed requests.
 */
export type R2Object = { bytes: Buffer; type: string; cacheControl: string; uploadedAt: Date };
export async function r2Double() {
  const account = "0123456789abcdef0123456789abcdef", accessKeyId = "r2-tests-key", secret = "r2-tests-not-a-secret";
  const names = { public: "pruebas-public", private: "pruebas-private" };
  const buckets: Record<string, Map<string, R2Object>> = { [names.public]: new Map(), [names.private]: new Map() };
  const state = { /** Requests that fail with 503 before one is answered. */ failures: 0, refused: 0, served: [] as { path: string; bytes: number }[], calls: [] as string[] };
  const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
  const mac = (key: Buffer | string, text: string) => createHmac("sha256", key).update(text).digest();

  /** The signature, from the request as it arrived: the text of its path and of its query. */
  function signedRight(req: IncomingMessage, rawPath: string, rawQuery: string, body: Buffer) {
    const pairs = rawQuery ? rawQuery.split("&") : [], query = new Map(pairs.map(pair => [decodeURIComponent(pair.split("=")[0]!), decodeURIComponent(pair.slice(pair.indexOf("=") + 1))]));
    const presigned = query.has("X-Amz-Signature"), header = String(req.headers.authorization ?? "").match(/^AWS4-HMAC-SHA256 Credential=([^,]+),\s*SignedHeaders=([^,]+),\s*Signature=([0-9a-f]{64})$/);
    if (!presigned && !header) return false;
    const [credential, signedNames, given] = presigned ? [query.get("X-Amz-Credential")!, query.get("X-Amz-SignedHeaders")!, query.get("X-Amz-Signature")!] : [header![1]!, header![2]!, header![3]!];
    const date = presigned ? query.get("X-Amz-Date")! : String(req.headers["x-amz-date"]), [key, day, region, service] = credential.split("/");
    if (key !== accessKeyId || region !== "auto" || service !== "s3" || !date.startsWith(day!)) return false;
    const age = Date.now() - Date.parse(date.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
    if (presigned ? req.method !== "GET" || age > Number(query.get("X-Amz-Expires")) * 1000 : Math.abs(age) > 15 * 60_000) return false;
    const payload = presigned ? "UNSIGNED-PAYLOAD" : String(req.headers["x-amz-content-sha256"]);
    if (!presigned && payload !== sha(body)) return false;
    const canonicalQuery = pairs.filter(pair => !pair.startsWith("X-Amz-Signature=")).sort().join("&");
    const canonical = `${req.method}\n${rawPath}\n${canonicalQuery}\n${signedNames.split(";").map(name => `${name}:${String(req.headers[name])}\n`).join("")}\n${signedNames}\n${payload}`;
    const signing = mac(mac(mac(mac(`AWS4${secret}`, day!), "auto"), "s3"), "aws4_request");
    return mac(signing, `AWS4-HMAC-SHA256\n${date}\n${day}/auto/s3/aws4_request\n${sha(canonical)}`).toString("hex") === given;
  }
  const xml = (res: ServerResponse, status: number, body: string) => { res.writeHead(status, { "Content-Type": "application/xml" }); res.end(`<?xml version="1.0" encoding="UTF-8"?>${body}`); };
  const file = (res: ServerResponse, object: R2Object, head: boolean, extra: Record<string, string> = {}) => {
    res.writeHead(200, { "Content-Type": object.type, "Content-Length": object.bytes.length, "Cache-Control": object.cacheControl, ...extra }); res.end(head ? undefined : object.bytes);
  };

  const s3 = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const body = Buffer.concat(chunks), [rawPath, rawQuery = ""] = req.url!.split("?") as [string, string?], [, bucket, ...rest] = decodeURIComponent(rawPath).split("/"), key = rest.join("/");
      const objects = buckets[bucket!], query = new URLSearchParams(rawQuery);
      state.calls.push(`${req.method} ${bucket}${key ? `/${key}` : ""}`);
      if (state.failures > 0) { state.failures--; return xml(res, 503, "<Error><Code>ServiceUnavailable</Code></Error>"); }
      if (!signedRight(req, rawPath, rawQuery, body)) { state.refused++; return xml(res, 403, "<Error><Code>SignatureDoesNotMatch</Code></Error>"); }
      if (!objects) return xml(res, 404, "<Error><Code>NoSuchBucket</Code></Error>");
      if (!key) {
        // Pages of 3, to go through the continuation.
        const prefix = query.get("prefix") ?? "", entries = new Map<string, string>();
        for (const [path, object] of [...objects].sort(([a], [b]) => a < b ? -1 : 1)) if (path.startsWith(prefix)) {
          const name = path.slice(prefix.length), folder = name.includes("/") ? `${prefix}${name.split("/")[0]}/` : null;
          entries.set(folder ?? path, folder ? `<CommonPrefixes><Prefix>${folder}</Prefix></CommonPrefixes>` : `<Contents><Key>${path}</Key><LastModified>${object.uploadedAt.toISOString()}</LastModified><ETag>&quot;x&quot;</ETag><Size>${object.bytes.length}</Size></Contents>`);
        }
        const after = query.get("continuation-token") ?? "", left = [...entries].filter(([name]) => name > after), page = left.slice(0, 3), more = left.length > 3;
        return xml(res, 200, `<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${page.at(-1)![0]}</NextContinuationToken>` : ""}${page.map(([, text]) => text).join("")}</ListBucketResult>`);
      }
      const object = objects.get(key);
      if (req.method === "PUT") {
        if (object && req.headers["if-none-match"] === "*") return xml(res, 412, "<Error><Code>PreconditionFailed</Code></Error>");
        objects.set(key, { bytes: body, type: String(req.headers["content-type"]), cacheControl: String(req.headers["cache-control"]), uploadedAt: new Date() });
        res.writeHead(200); return res.end();
      }
      if (req.method === "DELETE") { objects.delete(key); res.writeHead(204); return res.end(); }
      if (!object) { if (req.method === "HEAD") { res.writeHead(404); return res.end(); } return xml(res, 404, "<Error><Code>NoSuchKey</Code></Error>"); }
      return file(res, object, req.method === "HEAD");
    });
  });
  const open = createServer((req, res) => {
    const path = decodeURIComponent(req.url!.slice(1).split("?")[0]!), object = ["GET", "HEAD"].includes(req.method!) ? buckets[names.public]!.get(path) : undefined;
    if (!object) { res.writeHead(404, { "Content-Type": "text/html" }); return res.end("Not found"); }
    state.served.push({ path, bytes: object.bytes.length });
    // As R2: the CORS header only answers a request that brings an origin.
    return file(res, object, req.method === "HEAD", req.headers.origin ? { "Access-Control-Allow-Origin": req.headers.origin, Vary: "Origin" } : {});
  });
  for (const server of [s3, open]) { server.listen(0, "127.0.0.1"); await once(server, "listening"); }
  const url = (server: typeof s3) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { state, publicFiles: buckets[names.public]!, privateFiles: buckets[names.private]!, names, endpoint: url(s3), publicUrl: url(open),
    /** What the owner writes in Render, with the addresses of this computer. */
    env: { STORAGE_PROVIDER: "r2", R2_ACCOUNT_ID: account, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secret, R2_PUBLIC_BUCKET: names.public, R2_PRIVATE_BUCKET: names.private, R2_PUBLIC_BASE_URL: url(open), R2_TEST_ENDPOINT: url(s3) },
    close: () => { for (const server of [s3, open]) { server.closeAllConnections(); server.close(); } } };
}
