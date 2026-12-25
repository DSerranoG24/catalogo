import { z } from "zod";

function normalizeDeviceName(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ");
}
export function deviceNameKey(value: string) { return normalizeDeviceName(value).toLowerCase().normalize("NFC"); }
/** A brand or model name: no control characters, spaces collapsed (I-10 uses it too). */
export const deviceText = (max: number) => z.string().max(max * 4).regex(/^[^\p{Cc}\p{Cf}]*$/u)
  .transform(normalizeDeviceName).pipe(z.string().min(1).max(max))
  .refine(value => deviceNameKey(value).length <= 320);
