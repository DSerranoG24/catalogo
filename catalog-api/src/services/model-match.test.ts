import assert from "node:assert/strict";
import test from "node:test";
import { modelMatcher, nameWords, ownModelRule } from "./model-match";

// I-10c (docs/inventory-v2-contract.md, 9.17): which variants are of a model by their name.
const variant = (productName: string, value?: string, { attribute = "Modelo", brand = null as string | null, more = [] as { name: string; value: string }[] } = {}) =>
  ({ name: [productName, ...(value ? [value] : []), ...more.map(pair => pair.value)].join(" · "), productName, productBrand: brand, attributes: [...(value ? [{ name: attribute, value }] : []), ...more] });
const of = (names: string[], brandNames: string[]) => modelMatcher({ names, brandNames });
const named = (matcher: ReturnType<typeof of>, row: Parameters<ReturnType<typeof of>["reason"]>[0]) => matcher.reason(row) === "NAME";
const a36 = [of(["A36"], ["Samsung"]), of(["Galaxy A36"], ["Samsung"]), of(["A36"], ["Galaxy"]), of(["Samsung Galaxy A36", "A36"], ["Samsung"])];

test("I-10c: «A36» with or without brand, accents, capitals nor spaces; never «A36s», «A365» nor «A3»", () => {
  for (const matcher of a36) {
    for (const value of ["A36", "a36", "A 36", "a-36", "Galaxy A36", "samsung a36", "Samsung Galaxy A36", "SAMSUNG GÁLAXY A 36", "SamsungA36", "GalaxyA36", "A36 Negro", "A35/A36", "A36 y A37", "Mármol A36"]) assert.equal(named(matcher, variant("Forros Silicona", value)), true, value);
    for (const value of ["A36s", "A36 s", "A365", "A 365", "A3", "A3 65", "A37", "A136", "XA36", "A36+", "A36 Pro", "A36 5G", "Redmi A36", "Motorola A36", "Tab A36", "36", "Negro"]) assert.equal(named(matcher, variant("Forros Silicona", value)), false, value);
  }
});

test("I-10c: the name of the product also says the model, whole", () => {
  for (const name of ["Forro Samsung A36", "Forro A 36 antigolpes", "Vidrio Galaxy A36 (9H)", "Forro A36 + vidrio"]) assert.equal(named(a36[0]!, variant(name, "Negro", { attribute: "Color" })), true, name);
  assert.equal(named(a36[0]!, variant("Forro Samsung A36")), true, "without attributes");
  for (const name of ["Forro Samsung A36s", "Forro A365", "Forro Samsung A36 Plus", "Forro Redmi A36", "Cargador a 36 W"]) assert.equal(named(a36[0]!, variant(name, "Negro", { attribute: "Color" })), false, name);
  // With «Modelo», the attribute decides.
  assert.equal(named(a36[0]!, variant("Forros A36 y A37", "A37")), false);
  assert.equal(named(a36[0]!, variant("Forros A36 y A37", "A36")), true);
  assert.equal(named(a36[0]!, variant("Forros", "A36", { more: [{ name: "Versión", value: "Plus" }] })), false, "the next attribute may make it another phone");
  assert.equal(named(a36[0]!, variant("Forros", "A36", { more: [{ name: "Color", value: "Rojo vivo" }] })), true, "a colour is not a brand");
});

test("I-10c: another brand in the product means another phone; a numeric name needs its brand", () => {
  assert.equal(named(a36[0]!, variant("Forros Xiaomi", "A36")), false);
  assert.equal(named(a36[0]!, variant("Forro silicona", "A36", { brand: "Motorola" })), false);
  assert.equal(named(a36[0]!, variant("Forros Samsung y Motorola", "A36")), true);
  const iphone = of(["iPhone 13"], ["Apple"]), typed = of(["13"], ["iPhone"]);
  for (const matcher of [iphone, typed]) {
    for (const [name, value] of [["Forros", "iPhone 13"], ["Forros", "iphone13"], ["Forros", "Apple iPhone 13"], ["Forros iPhone", "13"], ["Forro iPhone silicona", "13"]] as const) assert.equal(named(matcher, variant(name, value)), true, `${name} · ${value}`);
    for (const [name, value] of [["Forros", "13"], ["Forros", "iPhone 13 Pro"], ["Forros iPhone", "13 Pro"], ["Forros", "iPhone 13 Pro Max"], ["Forros", "iPhone 13 mini"], ["Forros", "Redmi 13"], ["Forros", "Redmi Note 13"], ["Forros", "iPhone 130"]] as const) assert.equal(named(matcher, variant(name, value)), false, `${name} · ${value}`);
  }
  const pro = of(["iPhone 13 Pro"], ["Apple"]);
  assert.deepEqual(["iPhone 13 Pro", "iphone 13pro", "iPhone 13 Pro Max", "iPhone 13"].map(value => named(pro, variant("Forros", value))), [true, true, false, false]);
});

test("I-10c: models of two words, signs and aliases", () => {
  const note = [of(["Redmi Note 13"], ["Xiaomi"]), of(["Note 13"], ["Redmi"])];
  for (const matcher of note) assert.deepEqual(["Redmi Note 13", "redmi note13", "Xiaomi Redmi Note 13", "Redmi Note 13 Pro", "Redmi 13", "Redmi Note 13 5G", "Samsung Note 13"].map(value => named(matcher, variant("Forros", value))), [true, true, true, false, false, false, false]);
  const s23 = of(["Galaxy S23"], ["Samsung"]), plus = of(["Galaxy S23+"], ["Samsung"]);
  assert.deepEqual(["S23", "S23+", "S23 Ultra", "S23 FE"].map(value => named(s23, variant("Forros", value))), [true, false, false, false]);
  assert.deepEqual(["S23", "S23+", "Galaxy S23 +"].map(value => named(plus, variant("Forros", value))), [false, true, true]);
  const g54 = of(["Moto G54"], ["Motorola"]);
  assert.deepEqual(["G54", "G-54", "Moto G 54", "Motorola G54", "Moto G54 Power", "G54s"].map(value => named(g54, variant("Forros", value))), [true, true, true, true, false, false]);
  assert.equal(named(of(["Galaxy A36", "SM-A366"], ["Samsung"]), variant("Forros", "SM-A366")), true, "by an alias");
  assert.equal(named(of(["Redmi 12"], ["Xiaomi"]), variant("Forros", "Xiaomi 12")), false);
  assert.equal(named(of(["12"], ["Xiaomi"]), variant("Forros", "Redmi 12")), false);
});

test("I-10c: the words and the keys for the lookup", () => {
  assert.deepEqual(nameWords("Forro S23+ · Ñandú (9H)"), ["forro", "s23", "+", "nandu", "9h"]);
  assert.deepEqual(nameWords("A36 + vidrio, A36+vidrio"), ["a36", "vidrio", "a36", "vidrio"]);
  assert.deepEqual(of(["Galaxy S23+", "S23 Plus"], ["Samsung"]).keys, ["s23", "s23plus"]);
});

test("I-10c: «A36 5G» is named apart («nombre (5G)»), unless the account has that model", () => {
  for (const matcher of a36) {
    for (const value of ["A36 5G", "a36 5g", "A36-5G", "A36 (5G)", "A36 5 G", "Samsung Galaxy A36 5G", "A36 5G Negro"]) assert.equal(matcher.reason(variant("Forros Silicona", value)), "NAME_5G", value);
    for (const value of ["A36s 5G", "A365 5G", "A36 Pro 5G", "A36 5G Pro", "A36 5G+", "A36 4G", "Redmi A36 5G", "Tab A36 5G"]) assert.equal(matcher.reason(variant("Forros Silicona", value)), null, value);
    assert.equal(matcher.reason(variant("Forros Silicona", "A36 5G / A36")), "NAME", "it also says the A36 alone");
  }
  assert.equal(a36[0]!.reason(variant("Forro Samsung A36 5G", "Negro", { attribute: "Color" })), "NAME_5G", "in the product");
  assert.equal(a36[0]!.reason(variant("Forro Samsung A36 5G")), "NAME_5G", "without attributes");
  assert.equal(a36[0]!.reason(variant("Forros A36 5G y A37", "A37")), null, "«Modelo» decides");
  assert.equal(of(["13"], ["Redmi"]).reason(variant("Forros Redmi", "13 5G")), "NAME_5G", "a numeric name with its brand in the product");
  assert.equal(of(["A36", "A36 5G"], ["Samsung"]).reason(variant("Forros", "A36 5G")), "NAME", "an alias says they are the same");
  assert.equal(of(["A36 5G"], ["Samsung"]).reason(variant("Forros", "A36 5G")), "NAME"); assert.equal(of(["A36 5G"], ["Samsung"]).reason(variant("Forros", "A36")), null);
  const own = (names: string[], brandNames: string[]) => modelMatcher({ names: ["A36"], brandNames: ["Samsung"] }, [{ names: ["A36"], brandNames: ["Samsung"] }, { names, brandNames }]);
  for (const matcher of [own(["A36 5G"], ["Samsung"]), own(["Galaxy A36 5G"], ["Samsung"]), own(["A36 5G"], ["Galaxy"]), own(["SM-A366", "a36-5g"], ["Samsung"])]) {
    assert.equal(matcher.reason(variant("Forros", "A36 5G")), null); assert.equal(matcher.reason(variant("Forros", "A36")), "NAME");
  }
  for (const matcher of [own(["A36 5G"], ["Motorola"]), own(["A37 5G"], ["Samsung"])]) assert.equal(matcher.reason(variant("Forros", "A36 5G")), "NAME_5G", "another phone's");
});

test("I-12: a variant is already of a model by its name, also by an alias; «5G» and other phones are not", () => {
  const models = [{ modelId: "m14", names: ["iPhone 14 Pro", "IP 14 Pro"], brandNames: ["Apple"] }, { modelId: "m36", names: ["A36"], brandNames: ["Samsung"] }, { modelId: "m13", names: ["iPhone 13"], brandNames: ["Apple"] }];
  const isOwn = ownModelRule(models), [m14, m36, m13] = models;
  for (const [name, value] of [["Forro", "IP 14 Pro"], ["Forro", "iPhone 14 Pro"], ["Forro iPhone", "14 Pro"], ["Forro IP 14 Pro", undefined]] as const) assert.equal(isOwn(m14!, variant(name, value)), true, `${name} · ${value}`);
  for (const [name, value] of [["Forro", "IP 14 Pro Max"], ["Forro", "iPhone 14"], ["Forro", "iPhone 13"]] as const) assert.equal(isOwn(m14!, variant(name, value)), false, `${name} · ${value}`);
  assert.equal(isOwn(m36!, variant("Forro", "A36")), true); assert.equal(isOwn(m36!, variant("Forro", "A36 5G")), false, "a doubtful «5G» is not refused");
  assert.equal(isOwn(m13!, variant("Forro", "IP 14 Pro")), false);
  assert.equal(isOwn({ names: ["14 Pro"], brandNames: ["iPhone"] }, variant("Forro", "iPhone 14 Pro")), true, "a model not created yet, by the name written");
});
