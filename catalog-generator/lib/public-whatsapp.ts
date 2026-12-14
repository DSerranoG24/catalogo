/** The link to write to the store with a message ready; null when it has no WhatsApp. */
export function publicWhatsAppHref(phone: string | null, message: string) {
  const number = phone?.replace(/\D/g, "");
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : null;
}
