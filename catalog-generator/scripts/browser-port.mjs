import fs from "node:fs";

/** The DevTools port, or 0 while the browser is still writing the file (it exists before it can be read or has content). */
export function devToolsPort(file) {
  try { return Number(fs.readFileSync(file, "utf8").split(/\r?\n/)[0]) || 0; } catch { return 0; }
}

/** I-13: without this, a headless browser saves what it downloads in the real Downloads folder of the person. Allow it again only in a temporary folder. */
export const refuseDownloads = command => command("Browser.setDownloadBehavior", { behavior: "deny" });
