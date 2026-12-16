import { test } from "node:test";
import assert from "node:assert/strict";
import { cardPhoto, variantPhoto, variantPhotos } from "./inventory-photos";
import { eligibleVariants, photoRemovalImpact, storeState } from "./store-eligibility";

// I-8a (docs/inventory-v2-contract.md, 9.12): the only function that chooses photos.
const photo = (id: string) => ({ id, storagePath: `owner/inventory/${id}.webp` });
const terms = { unitSalePrice: 50_000n, offerPrice: null, offerStartsOn: null, offerEndsOn: null };
const variant = (id: string, images: ReturnType<typeof photo>[] = []) => ({ id, commercialTerms: terms as typeof terms | null, images });
const reference = (images: ReturnType<typeof photo>[], variants: ReturnType<typeof variant>[]) =>
  ({ status: "ACTIVE" as const, storeHidden: false, internalUse: false, kind: "QUANTITY" as const, category: null, images, variants });

test("a variant shows its own photos; without them, the general ones; never both", () => {
  const general = [photo("g1"), photo("g2")];
  assert.deepEqual(variantPhotos({ images: general }, { images: [photo("v1"), photo("v2")] }), { photos: [photo("v1"), photo("v2")], source: "VARIANT" });
  assert.deepEqual(variantPhotos({ images: general }, { images: [] }), { photos: general, source: "GENERAL" });
  assert.deepEqual(variantPhotos({ images: [] }, { images: [] }), { photos: [], source: "NONE" });
  assert.deepEqual(variantPhoto({ images: general }, { images: [] }), photo("g1"));
  assert.equal(variantPhoto({ images: [] }, { images: [] }), null);
});

test("the card: the main general photo; without general photos, the main one of the first variant that has its own", () => {
  assert.deepEqual(cardPhoto({ images: [photo("g1"), photo("g2")] }, [{ images: [photo("v1")] }]), photo("g1"));
  assert.deepEqual(cardPhoto({ images: [] }, [{ images: [] }, { images: [photo("v2a"), photo("v2b")] }, { images: [photo("v3")] }]), photo("v2a"));
  assert.equal(cardPhoto({ images: [] }, [{ images: [] }]), null);
  assert.equal(cardPhoto({ images: [] }, []), null);
});

test("eligibility: a variant without its own photo is in the store with a general one, and leaves when that one is removed", () => {
  const withGeneral = reference([photo("g1")], [variant("own", [photo("v1")]), variant("bare")]);
  assert.deepEqual(eligibleVariants(withGeneral).map(row => row.id), ["own", "bare"]);
  const without = { ...withGeneral, images: [] };
  assert.deepEqual(eligibleVariants(without).map(row => row.id), ["own"]);
  assert.deepEqual(storeState(without).variants.get("bare"), { eligible: false, reasons: ["NO_PHOTO"] });
  assert.deepEqual(photoRemovalImpact(withGeneral, without), { variantsWithoutPhoto: 1, variantsLeavingStore: 1, referenceLeavesStore: false });
  // With another general photo nobody loses one.
  const two = reference([photo("g1"), photo("g2")], withGeneral.variants);
  assert.deepEqual(photoRemovalImpact(two, { ...two, images: [photo("g2")] }), { variantsWithoutPhoto: 0, variantsLeavingStore: 0, referenceLeavesStore: false });
  // The only photo of the only variant: the reference leaves the store.
  const single = reference([], [variant("one", [photo("v1")])]);
  assert.deepEqual(photoRemovalImpact(single, reference([], [variant("one")])), { variantsWithoutPhoto: 1, variantsLeavingStore: 1, referenceLeavesStore: true });
  // A variant without a price has no photo to lose from the store: it counts without photo, not as leaving.
  const unpriced = reference([photo("g1")], [{ ...variant("bare"), commercialTerms: null }]);
  assert.deepEqual(photoRemovalImpact(unpriced, { ...unpriced, images: [] }), { variantsWithoutPhoto: 1, variantsLeavingStore: 0, referenceLeavesStore: false });
});
