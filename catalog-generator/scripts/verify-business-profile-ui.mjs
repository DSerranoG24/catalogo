import assert from "node:assert/strict";
import { businessBody, businessErrors, businessFailure, businessForm, countryOptions, fieldErrors, parseBusiness, parseSavedBusiness, sameForm } from "../lib/business-profile-ui.mjs";
import { normalizeWhatsappPhone, whatsappInput, whatsappText } from "../lib/whatsapp-phone.mjs";

// «Mi negocio», C-7 (docs/catalog-contract.md, 4.7). The same cases as catalog-api/src/services/business-profile.test.ts.
for (const value of ["3001234567", "300 123 4567", "(300) 123-4567", "57 300 123 4567", "+57 300 123 4567"]) assert.equal(normalizeWhatsappPhone(value, "CO"), "+573001234567", value);
for (const country of ["CO", "MX"]) assert.equal(normalizeWhatsappPhone("+52 55 1234 5678", country), "+525512345678");
for (const value of ["", null, "6012345678", "30012345", "+57 300 123", "+0123456789", "+1234567890123456", "300 ABC 4567"]) assert.equal(normalizeWhatsappPhone(value, "CO"), null, String(value));
for (const value of ["3001234567", "573001234567", "5512345678"]) assert.equal(normalizeWhatsappPhone(value, "MX"), null, value);
assert.equal(normalizeWhatsappPhone("3001234567"), "+573001234567", "an API before C-7 says no country");
for (const value of ["", " ", "+", "+57 "]) assert.deepEqual(whatsappInput(value), { phone: null, error: "" });
assert.match(whatsappInput("601 234 5678").error, /celular de 10 dígitos/); assert.match(whatsappInput("3001234567", "MX").error, /^Escribe el número con \+/);
assert.deepEqual([whatsappText("+573001234567"), whatsappText("+525512345678")], ["+57 300 123 4567", "+525512345678"]);

const empty = Object.fromEntries(["description", "logoUrl", "whatsappPhone", "whatsappMessage", "phone", "email", "address", "businessHours", "mapUrl", "instagramUrl", "facebookUrl", "tiktokUrl", "nit", "quotationTerms"].map(key => [key, null]));
const profile = { businessName: "Mi negocio", country: "CO", ...empty, whatsappPhone: "+573001234567" }, reply = { saved: true, version: 2, profile };
assert.deepEqual([parseBusiness({ result: reply }), parseSavedBusiness({ result: { result: reply, idempotent: false } })], [reply, reply]);
for (const broken of [{}, { ...reply, saved: "yes" }, { ...reply, version: -1 }, { ...reply, profile: { ...profile, country: "Colombia" } }, { ...reply, profile: { ...profile, nit: undefined } }]) assert.throws(() => parseBusiness({ result: broken }), /No se pudieron validar/);

const form = businessForm(profile);
assert.ok(!("logoUrl" in form) && Object.values(form).every(value => typeof value === "string")); assert.equal(form.whatsappPhone, "+57 300 123 4567");
assert.deepEqual([sameForm(form, { ...form, nit: " " }), sameForm(form, { ...form, nit: "900" })], [true, false]);
assert.deepEqual(businessErrors(form), {}); assert.deepEqual(Object.keys(businessErrors({ ...form, businessName: " ", whatsappPhone: "601 234 5678" })), ["businessName", "whatsappPhone"]);
assert.deepEqual(Object.keys(businessErrors({ ...form, country: "MX", whatsappPhone: "300 123 4567" })), ["whatsappPhone"]);
const body = businessBody({ ...form, businessName: " Mi negocio ", whatsappPhone: "300 123 4567" });
assert.deepEqual([body.businessName, body.whatsappPhone, body.nit, businessBody({ ...form, whatsappPhone: "" }).whatsappPhone], ["Mi negocio", "+573001234567", "", null]);
assert.equal(Object.keys(body).length, 15, "the save is the whole ficha");

const countries = countryOptions("MX");
assert.deepEqual([countries[0], countries.filter(item => item.code === "MX").length, countryOptions("AQ").some(item => item.code === "AQ")], [{ code: "CO", name: "Colombia" }, 1, true]);
assert.deepEqual([fieldErrors({ fields: { nit: "Revisa el NIT.", phone: 3 } }), fieldErrors(null)], [{ nit: "Revisa el NIT." }, {}]);
for (const code of ["INVALID_BUSINESS_INPUT", "VERSION_CONFLICT", "IDEMPOTENCY_CONFLICT", "BUSINESS_NEEDED_BY_STORE", "BUSINESS_NOT_SAVED", "LOGO_REQUIRED", "INVALID_IMAGE_CONTENT", "BUSINESS_UNAVAILABLE", "ROUTE_NOT_FOUND", "OTHER_CODE"]) {
  const failure = businessFailure({ status: 409, code }); assert.doesNotMatch(`${failure.title} ${failure.detail}`, /[A-Z]{4,}_/, code); assert.ok(failure.title && failure.detail, code);
}
assert.equal(businessFailure(new Error("red")).action, "retry");
console.log("business-profile-ui: OK");
