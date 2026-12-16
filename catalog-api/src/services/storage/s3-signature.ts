import { createHash, createHmac } from "node:crypto";

/**
 * AWS Signature Version 4, what the S3 API of R2 asks for. Only node:crypto: the API needs a few simple operations and the official client
 * brings many packages. s3-signature.test.ts checks it with the examples AWS publishes.
 */
export type S3Credentials = { accessKeyId: string; secretAccessKey: string; region: string };
export const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
export const EMPTY_HASH = sha256("");
const hmac = (key: Buffer | string, text: string) => createHmac("sha256", key).update(text).digest();
/** RFC 3986: also what encodeURIComponent leaves as it is. */
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
export const encodeKey = (path: string) => path.split("/").map(encode).join("/");
export const queryString = (query: Record<string, string>) => Object.keys(query).sort().map(name => `${encode(name)}=${encode(query[name]!)}`).join("&");
export const amzDate = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "");

type Signed = { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; payloadHash: string; date: string };
/** `path` already encoded; `headers` with lower case names. */
export function signature({ method, path, query, headers, payloadHash, date }: Signed, { secretAccessKey, region }: S3Credentials) {
  const names = Object.keys(headers).sort(), scope = `${date.slice(0, 8)}/${region}/s3/aws4_request`;
  const canonical = [method, path, queryString(query), ...names.map(name => `${name}:${headers[name]!.trim()}`), "", names.join(";"), payloadHash].join("\n");
  const key = [date.slice(0, 8), region, "s3", "aws4_request"].reduce<Buffer | string>((parent, part) => hmac(parent, part), `AWS4${secretAccessKey}`);
  return { signature: hmac(key, ["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n")).toString("hex"), scope, signedHeaders: names.join(";") };
}

type HeaderRequest = { method: string; host: string; path: string; query?: Record<string, string>; headers?: Record<string, string>; payloadHash?: string };
/** The headers of a request, with its authorization. fetch writes `host` itself. */
export function signedHeaders(request: HeaderRequest, credentials: S3Credentials, now = new Date()): Record<string, string> {
  const date = amzDate(now), payloadHash = request.payloadHash ?? EMPTY_HASH;
  const sent = { ...request.headers, "x-amz-content-sha256": payloadHash, "x-amz-date": date };
  const result = signature({ method: request.method, path: request.path, query: request.query ?? {}, headers: { ...sent, host: request.host }, payloadHash, date }, credentials);
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${result.scope},SignedHeaders=${result.signedHeaders},Signature=${result.signature}` };
}

/** The query of a GET that anybody who has it can open until it expires. `ttl` in seconds. */
export function presignedQuery(request: { host: string; path: string; ttl: number }, credentials: S3Credentials, now = new Date()) {
  const date = amzDate(now);
  const query: Record<string, string> = { "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": `${credentials.accessKeyId}/${date.slice(0, 8)}/${credentials.region}/s3/aws4_request`,
    "X-Amz-Date": date, "X-Amz-Expires": String(request.ttl), "X-Amz-SignedHeaders": "host" };
  const result = signature({ method: "GET", path: request.path, query, headers: { host: request.host }, payloadHash: "UNSIGNED-PAYLOAD", date }, credentials);
  return `${queryString(query)}&X-Amz-Signature=${result.signature}`;
}
