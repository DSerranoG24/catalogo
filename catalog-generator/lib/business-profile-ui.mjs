// «Mi negocio», C-7 (docs/catalog-contract.md, 4.7): reply validators, form and texts of the ficha of the business.
import { inventoryFailure } from "./inventory-v2-ui.mjs";
import { whatsappInput, whatsappText } from "./whatsapp-phone.mjs";

const invalid = () => { throw new Error("No se pudieron validar los datos del negocio."); };
const object = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const OPTIONAL = ["description", "whatsappPhone", "whatsappMessage", "phone", "email", "address", "businessHours", "mapUrl", "instagramUrl", "facebookUrl", "tiktokUrl", "nit", "quotationTerms"];
export const BUSINESS_PATH = "/dashboard/cuenta/negocio";

function parse(value) {
  if (!object(value) || typeof value.saved !== "boolean" || !Number.isSafeInteger(value.version) || value.version < 0 || !object(value.profile) || typeof value.profile.businessName !== "string" || !/^[A-Z]{2}$/.test(value.profile.country)
    || ![...OPTIONAL, "logoUrl"].every(key => value.profile[key] === null || typeof value.profile[key] === "string")) invalid();
  return { saved: value.saved, version: value.version, profile: value.profile };
}
/** GET /business-profile. `saved` false: the data of the store as a proposal, or nothing. */
export const parseBusiness = value => parse(value?.result);
/** PUT /business-profile and its logo. */
export const parseSavedBusiness = value => parse(value?.result?.result);

/** The ficha as the fields of the form: text, never null. The logo goes apart. */
export const businessForm = profile => ({ businessName: profile.businessName, country: profile.country, ...Object.fromEntries(OPTIONAL.map(key => [key, key === "whatsappPhone" && profile[key] ? whatsappText(profile[key]) : profile[key] ?? ""])) });
export const sameForm = (a, b) => Object.keys(a).every(key => a[key].trim() === b[key].trim());
/** What can be told before asking the server, which checks every field. */
export function businessErrors(form) {
  const whatsapp = whatsappInput(form.whatsappPhone, form.country).error;
  return { ...(form.businessName.trim() ? {} : { businessName: "Escribe el nombre comercial." }), ...(whatsapp ? { whatsappPhone: whatsapp } : {}) };
}
export const businessBody = form => ({ ...Object.fromEntries(Object.entries(form).map(([key, value]) => [key, value.trim()])), whatsappPhone: whatsappInput(form.whatsappPhone, form.country).phone });
/** The messages by field of an INVALID_BUSINESS_INPUT. */
export const fieldErrors = details => object(details?.fields) ? Object.fromEntries(Object.entries(details.fields).filter(([, text]) => typeof text === "string")) : {};

const COUNTRIES = ("AD AE AF AG AI AL AM AO AR AT AU AW AZ BA BB BD BE BF BG BH BI BJ BM BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL CM CN CO CR CU CV CW CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FR GA GB GD GE GF GH GM GN GP GQ GR GT GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KM KN KP KR KW KY KZ "
  + "LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MK ML MM MN MO MQ MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NZ OM PA PE PF PG PH PK PL PR PS PT PY QA RE RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS ST SV SY SZ TD TG TH TJ TL TM TN TR TT TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WS YE ZA ZM ZW").split(" ");
/** Colombia first, the rest by name. `current` is always there. */
export function countryOptions(current = "CO") {
  const names = new Intl.DisplayNames(["es"], { type: "region" });
  return [...new Set([...COUNTRIES, current])].map(code => ({ code, name: names.of(code) ?? code })).sort((a, b) => Number(b.code === "CO") - Number(a.code === "CO") || a.name.localeCompare(b.name, "es"));
}

const ERRORS = {
  INVALID_BUSINESS_INPUT: { title: "Revisa los datos marcados", detail: "Corrígelos y vuelve a guardar.", action: null },
  VERSION_CONFLICT: { title: "Los datos cambiaron en otra parte", detail: "Recarga para ver los actuales. Lo que escribiste aquí no se guardó.", action: "reload" },
  IDEMPOTENCY_CONFLICT: { title: "Esa operación ya se usó con otros datos", detail: "Recarga e inténtalo de nuevo.", action: "reload" },
  BUSINESS_NEEDED_BY_STORE: { title: "Tu tienda necesita el WhatsApp", detail: "Está publicada y por ahí te llegan los pedidos. Para quitarlo, pasa antes la tienda a borrador en Catálogo.", action: null },
  BUSINESS_NOT_SAVED: { title: "Guarda primero los datos de tu negocio", detail: "Después puedes subir el logo.", action: null },
  LOGO_REQUIRED: { title: "Elige una imagen para el logo", detail: "Puede ser PNG, JPG o WebP, de hasta 5 MB.", action: null },
  INVALID_IMAGE_CONTENT: { title: "Esa imagen no se puede usar", detail: "Elige un archivo PNG, JPG o WebP, de hasta 5 MB.", action: null },
  BUSINESS_UNAVAILABLE: { title: "El servidor no pudo completar la acción", detail: "Reintenta: se enviará la misma operación y no se duplicará.", action: "retry" },
  // This screen can arrive before its API during a deployment.
  ROUTE_NOT_FOUND: { title: "Esta pantalla se está publicando", detail: "Inténtalo de nuevo en unos minutos.", action: "reload" },
};
/** Failure of «Mi negocio», never a raw code. */
export const businessFailure = error => typeof error?.status === "number" && ERRORS[error.code] ? { ...ERRORS[error.code] } : inventoryFailure(error);
