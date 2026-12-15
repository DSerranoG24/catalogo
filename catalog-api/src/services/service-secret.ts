import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Contraseña, PIN o patrón del equipo de un cliente (Servicio técnico, F4-1; docs/f4-diagnostico.md, sección 5).
 *
 * AES-256-GCM con IV aleatorio de 12 bytes. La cuenta y la orden son datos autenticados: el texto cifrado de una orden no se puede
 * descifrar en otra. Formato: `v1.<clave>.<iv>.<etiqueta>.<cifrado>` en base64url; la base rechaza cualquier otra cosa
 * (service_orders_unlock_secret_check).
 *
 * Claves: variable SERVICE_SECRET_KEYS = `k1:<32 bytes en base64>`; al rotar, `k2:<…>,k1:<…>`: la primera cifra y las demás solo
 * descifran. Sin la variable, o si está mal escrita, la API arranca igual y este campo queda desactivado (SERVICE_SECRET_UNAVAILABLE):
 * nunca se guarda sin cifrar ni con una clave por defecto.
 *
 * El valor no va en logs, recibos, requestHash, listas ni mensajes de error.
 */
export class ServiceSecretError extends Error {
  constructor(readonly code: "SERVICE_SECRET_UNAVAILABLE" | "SERVICE_SECRET_INVALID", readonly status: number) { super(code); }
}

type Keys = { id: string; key: Buffer }[];
const unavailable = () => new ServiceSecretError("SERVICE_SECRET_UNAVAILABLE", 503);

/** Todo o nada: una entrada mal escrita invalida la variable entera, para que un error al rotar se note y no cifre con otra clave. */
function parseKeys(value: string | undefined): Keys {
  const entries = (value ?? "").split(",").map(entry => entry.trim());
  const keys = entries.map(entry => {
    const [, id, encoded] = entry.match(/^([a-z0-9]{1,16}):([A-Za-z0-9+/]{43}=)$/) ?? [];
    return id && encoded ? { id, key: Buffer.from(encoded, "base64") } : null;
  });
  if (keys.some(key => !key || key.key.length !== 32)) return [];
  const valid = keys as Keys;
  return new Set(valid.map(key => key.id)).size === valid.length ? valid : [];
}

const aad = (ownerId: string, orderId: string) => Buffer.from(`service-order-unlock:v1:${ownerId}:${orderId}`, "utf8");

export function makeServiceSecret(readKeys: () => string | undefined = () => process.env.SERVICE_SECRET_KEYS) {
  return {
    available: () => parseKeys(readKeys()).length > 0,

    encrypt(ownerId: string, orderId: string, value: string) {
      const [current] = parseKeys(readKeys());
      if (!current) throw unavailable();
      if (!value || value.length > 200) throw new ServiceSecretError("SERVICE_SECRET_INVALID", 400);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", current.key, iv).setAAD(aad(ownerId, orderId));
      const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return ["v1", current.id, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
    },

    decrypt(ownerId: string, orderId: string, stored: string) {
      const keys = parseKeys(readKeys());
      if (!keys.length) throw unavailable();
      const [version, id, iv, tag, body] = stored.split(".");
      const found = keys.find(key => key.id === id);
      // Cifrada con una clave que ya no está: no se puede leer, hay que preguntarla otra vez al cliente.
      if (version === "v1" && id && !found) throw unavailable();
      try {
        const tagBytes = Buffer.from(tag!, "base64url");
        if (version !== "v1" || tagBytes.length !== 16) throw new Error();
        const decipher = createDecipheriv("aes-256-gcm", found!.key, Buffer.from(iv!, "base64url"), { authTagLength: 16 }).setAAD(aad(ownerId, orderId));
        decipher.setAuthTag(tagBytes);
        return Buffer.concat([decipher.update(Buffer.from(body!, "base64url")), decipher.final()]).toString("utf8");
      } catch { throw new ServiceSecretError("SERVICE_SECRET_INVALID", 500); }
    },
  };
}

export const serviceSecret = makeServiceSecret();
