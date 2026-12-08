import { z } from "zod";
import { normalizeWhatsappPhone } from "../services/whatsapp-phone";
import { httpUrlSchema, nitSchema, phoneSchema } from "./catalog.schema";

/** ISO 3166-1 alpha-2. */
const COUNTRIES = new Set(("AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ "
  + "DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ "
  + "LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW "
  + "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW").split(" "));

const operation = { operationId: z.uuid(), requestId: z.uuid().optional(), expectedVersion: z.number().int().min(0) };
/** An empty field is a field without data. */
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(value => typeof value === "string" && !value.trim() ? null : value, schema.nullable());
const text = (max: number) => optional(z.string().trim().max(max));

/** The whole ficha: a save replaces every field. The logo has its own route. `expectedVersion` 0: there is no ficha yet. */
export const saveBusinessProfileSchema = z.object({
  ...operation,
  businessName: z.string().trim().min(1).max(100), description: text(500),
  country: z.string().refine(value => COUNTRIES.has(value)).default("CO"),
  whatsappPhone: text(30), whatsappMessage: text(500), phone: optional(phoneSchema), email: optional(z.string().trim().email().max(254)),
  address: text(250), businessHours: text(500), mapUrl: optional(httpUrlSchema),
  instagramUrl: optional(httpUrlSchema), facebookUrl: optional(httpUrlSchema), tiktokUrl: optional(httpUrlSchema),
  nit: optional(nitSchema), quotationTerms: text(4000),
}).strict().transform((value, context) => {
  const whatsappPhone = value.whatsappPhone === null ? null : normalizeWhatsappPhone(value.whatsappPhone, value.country);
  if (value.whatsappPhone !== null && whatsappPhone === null) context.addIssue({ code: "custom", path: ["whatsappPhone"], message: "Número no válido" });
  return { ...value, whatsappPhone };
});
export type SaveBusinessProfile = z.infer<typeof saveBusinessProfileSchema>;
/** Multipart fields arrive as text. */
export const businessLogoSchema = z.object({ ...operation, expectedVersion: z.coerce.number().int().min(1) }).strict();
