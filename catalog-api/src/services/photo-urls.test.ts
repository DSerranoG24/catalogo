import assert from "node:assert/strict";
import test from "node:test";
import { makeStableUrls, signatureSeconds } from "./photo-urls";
import { isStoredFilePath, isWrittenFilePath, originalPath, thumbnailPath, withThumbnails } from "./storage-path";

const uuid = (number: number) => `${number.toString(16).padStart(8, "0")}-1111-4111-8111-111111111111`;
const MINUTE = 60_000, HOUR = 60 * MINUTE;

test("P-1: the same photo has the same URL all day, and another one after 3:00 a.m. in Bogotá", async () => {
  let now = Date.parse("2026-12-15T03:30:00-05:00"), signatures = 0;
  const asked: string[][] = [], seconds: number[] = [];
  const urls = makeStableUrls(async (paths, expiresIn) => { signatures++; asked.push(paths); seconds.push(expiresIn); return new Map(paths.map(path => [path, `${path}?token=${signatures}`])); }, () => now);
  const first = (await urls.sign(["a", "b", "a"])).get("a");
  assert.deepEqual(asked, [["a", "b"]], "each path once");
  now = Date.parse("2026-12-16T02:59:00-05:00");
  assert.equal((await urls.sign(["a"])).get("a"), first); assert.equal(signatures, 1);
  await urls.sign(["a", "c"]); assert.deepEqual(asked.at(-1), ["c"], "only the new one is signed");
  assert.equal(seconds.at(-1), 61 * 60, "a URL given at the last minute still lasts an hour");
  now += 2 * MINUTE;
  assert.notEqual((await urls.sign(["a"])).get("a"), first);
  assert.equal(signatureSeconds(Date.parse("2026-12-15T03:00:00-05:00")), 25 * 3600);
});

test("P-1: a file that is not there is asked for again after ten minutes, or at once if it was just uploaded", async () => {
  let now = Date.parse("2026-12-15T10:00:00-05:00"), asked = 0;
  const files = new Set<string>();
  const urls = makeStableUrls(async paths => { asked++; return new Map(paths.filter(path => files.has(path)).map(path => [path, `${path}?${asked}`])); }, () => now);
  assert.equal((await urls.sign(["x"])).size, 0);
  files.add("x"); now += 9 * MINUTE; assert.equal((await urls.sign(["x"])).size, 0); assert.equal(asked, 1);
  now += 2 * MINUTE; assert.equal((await urls.sign(["x"])).size, 1);
  assert.equal((await urls.sign(["y"])).size, 0); files.add("y"); urls.forget(["y"]);
  assert.equal((await urls.sign(["y"])).size, 1);
});

test("P-1: two requests at once share the first URL, and a failed signature is not remembered", async () => {
  let count = 0, fail = true;
  const urls = makeStableUrls(async paths => { if (fail) throw new Error("offline"); const number = ++count; await new Promise(resolve => setTimeout(resolve, 5 * number)); return new Map(paths.map(path => [path, `${path}?${number}`])); }, () => HOUR * 30);
  await assert.rejects(urls.sign(["a"]), /offline/); fail = false;
  const [one, two] = await Promise.all([urls.sign(["a"]), urls.sign(["a"])]);
  assert.equal(one.get("a"), two.get("a"));
});

test("P-1: the thumbnail of a photo is next to it, with a derived name, and is never a path of a row", () => {
  const folder = `${uuid(1)}/inventory/products/${uuid(2)}`, photo = `${folder}/${uuid(3)}.webp`, thumbnail = `${folder}/${uuid(3)}.thumb.webp`;
  assert.equal(thumbnailPath(photo), thumbnail); assert.equal(originalPath(thumbnail), photo); assert.equal(originalPath(photo), photo);
  assert.deepEqual([isStoredFilePath(photo), isStoredFilePath(thumbnail), isWrittenFilePath(thumbnail)], [true, false, true]);
  assert.deepEqual(withThumbnails([photo]), [photo, thumbnail]);
  assert.equal(thumbnailPath(thumbnail), null);
  assert.equal(thumbnailPath(`${uuid(1)}/banners/${uuid(3)}.webp`), null, "banners have none");
  assert.equal(thumbnailPath("manual/photo.webp"), null);
  assert.equal(isWrittenFilePath("manual/photo.thumb.webp"), false);
});
