import { inflateSync } from "node:zlib";

/** Only for tests: the text that PDFKit wrote in a PDF, with its data (title, author) first. */
export function extractPdfText(pdf: Buffer): string {
  const raw = pdf.toString("latin1");
  const info = [...raw.matchAll(/\/(?:Title|Author) \(([^)]*)\)/g)].map(match => match[1]!.replace(/\0/g, ""));
  return [...info, ...[...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(match => {
    try {
      const content = inflateSync(Buffer.from(match[1] ?? "", "latin1")).toString("latin1");
      return [...content.matchAll(/<([0-9a-f]+)>/gi)].map(m => Buffer.from(m[1] ?? "", "hex").toString("latin1")).join("");
    } catch { return ""; }
  })].join("\n");
}
