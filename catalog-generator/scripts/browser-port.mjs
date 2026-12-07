import fs from "node:fs";

/** The DevTools port, or 0 while the browser is still writing the file (it exists before it can be read or has content). */
export function devToolsPort(file) {
  try { return Number(fs.readFileSync(file, "utf8").split(/\r?\n/)[0]) || 0; } catch { return 0; }
}
