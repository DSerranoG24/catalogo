/// <reference lib="webworker" />
import { fileErrorText, readImport, requireExcel } from "./reader";
// The file is read here: no network and no other worker.
const scope = self as unknown as DedicatedWorkerGlobalScope;
Object.defineProperty(scope, "Worker", { value: undefined, writable: false });
Object.defineProperty(scope, "fetch", { value: () => { throw new Error("Lectura de red no permitida."); }, writable: false });
scope.onmessage = async (event: MessageEvent<File>) => {
  try {
    requireExcel(event.data);
    const { readSheet } = await import("read-excel-file/web-worker");
    scope.postMessage({ ok: true, file: await readImport(new Uint8Array(await event.data.arrayBuffer()), (data, sheet) => readSheet(data, sheet)) });
  } catch (error) { scope.postMessage({ ok: false, message: fileErrorText(error) }); }
  finally { scope.close(); }
};
