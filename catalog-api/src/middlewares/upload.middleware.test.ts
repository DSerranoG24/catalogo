import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { PHOTO_MAX_BYTES, uploadPhoto, validateImageContent, type PhotoRequest } from "./upload.middleware";

/** The header of a PNG of that size; what follows is padding. */
const png = (side: number, bytes = 100) => {
  const header = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8); header.write("IHDR", 12, "ascii"); header.writeUInt32BE(side, 16); header.writeUInt32BE(side, 20);
  return Buffer.concat([header, Buffer.alloc(Math.max(0, bytes - header.length))]);
};
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

test("P-1: a photo of more than 1.5 MB is refused in Spanish, and a thumbnail that is not one is ignored", async () => {
  const app = express();
  app.post("/", uploadPhoto, validateImageContent, (req, res) => { res.json({ photo: req.file?.size ?? null, thumbnail: (req as PhotoRequest).thumbnail?.length ?? null }); });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const send = async (files: Record<string, [Buffer, string]>) => {
    const body = new FormData();
    for (const [name, [buffer, type]] of Object.entries(files)) body.append(name, new Blob([new Uint8Array(buffer)], { type }), "foto");
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { method: "POST", body });
    return { status: response.status, body: await response.json() as { photo?: number; thumbnail?: number | null; error?: string; message?: string } };
  };
  try {
    const image: [Buffer, string] = [png(1600, 250_000), "image/png"];
    assert.deepEqual((await send({ image })).body, { photo: 250_000, thumbnail: null }, "a panel before P-1");
    assert.deepEqual((await send({ image, thumbnail: [png(400, 30_000), "image/png"] })).body, { photo: 250_000, thumbnail: 30_000 });
    for (const [why, thumbnail] of [["larger than 400 px", png(401)], ["heavier than 150 KB", png(400, 150 * 1024 + 1)], ["another type", jpeg], ["not an image", Buffer.from("hola")]] as const) {
      assert.deepEqual((await send({ image, thumbnail: [thumbnail, "image/png"] })).body, { photo: 250_000, thumbnail: null }, why);
    }
    assert.equal((await send({ image: [png(1600, PHOTO_MAX_BYTES), "image/png"] })).status, 200);
    const heavy = await send({ image: [png(4000, PHOTO_MAX_BYTES + 1), "image/png"] });
    assert.deepEqual([heavy.status, heavy.body.error], [413, "IMAGE_TOO_LARGE"]);
    assert.match(heavy.body.message!, /^La foto pesa más de 1,5 MB\./); assert.ok(!heavy.body.message!.includes("_"));
  } finally { server.closeAllConnections(); server.close(); }
});
