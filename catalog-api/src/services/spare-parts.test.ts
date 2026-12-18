import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSellable, PART_NOT_SELLABLE, VARIANT_ARCHIVED } from "./spare-parts";

test("a spare part (F4-3) and a variant archived with «Quitar variante» (I-12) are not sold; any other is", () => {
  assert.doesNotThrow(() => assertSellable([{ archivedAt: null, product: { internalUse: false } }, null, undefined, {}]));
  assert.throws(() => assertSellable([{ product: { internalUse: true } }]), new RegExp(PART_NOT_SELLABLE));
  assert.throws(() => assertSellable([{ archivedAt: new Date(), product: { internalUse: false } }]), new RegExp(VARIANT_ARCHIVED));
  // A part that was also archived answers as a part, the reason that the old panels already explain.
  assert.throws(() => assertSellable([{ archivedAt: new Date(), product: { internalUse: true } }]), new RegExp(PART_NOT_SELLABLE));
});
