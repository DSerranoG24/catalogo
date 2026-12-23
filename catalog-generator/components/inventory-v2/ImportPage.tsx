"use client";

// Inventario I-11 (docs/inventory-v2-contract.md, 9.19): «Importar / Exportar Excel». Four steps: Descargar, Subir, Revisar and Confirmar.
// The file is read in the browser; the API says what each row will do and nothing changes until it is confirmed, in parts that go on if cut.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, CheckCircle2, Download, FileSpreadsheet, Upload } from "lucide-react";
import { apiRequest, ApiError } from "@/lib/api";
import type { ReadFile } from "@/lib/inventory-import/reader";
import { FILTERS, importFailure, issueText, namesText, parseApplied, parseOverview, parsePreview, plural, progress, resultLines, rowActions, rowChanges, rowCost, rowDetails, rowsText, summaryCards, totals, withApplied, type Filter, type Overview, type Row, type View } from "@/lib/inventory-import/ui";
import { focus, ghost, Notice, Pill, primary, secondary } from "./shared";

const PAGE = 50;
const STEPS = ["Descargar", "Subir", "Revisar", "Confirmar"];
const card = "rounded-3xl bg-white p-4 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-6";
type Failure = { title: string; detail: string };

/** Reads the file in its own worker, at most 30 seconds. */
function readFile(file: File): Promise<ReadFile> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../../lib/inventory-import/reader.worker.ts", import.meta.url), { type: "module" });
    const end = (work: () => void) => { window.clearTimeout(timer); worker.terminate(); work(); };
    const timer = window.setTimeout(() => end(() => reject(new Error("El archivo tarda demasiado en leerse. Divídelo en dos y vuelve a intentarlo."))), 30_000);
    worker.onmessage = (event: MessageEvent<{ ok: true; file: ReadFile } | { ok: false; message: string }>) => { const reply = event.data; end(() => reply.ok ? resolve(reply.file) : reject(new Error(reply.message))); };
    worker.onerror = () => end(() => reject(new Error("No pudimos leer el archivo. Recarga la página y vuelve a intentarlo.")));
    worker.postMessage(file);
  });
}
async function saveFile(path: string, name: string) {
  let response: Response;
  try { response = await fetch(`/api/backend${path}`, { credentials: "same-origin", cache: "no-store" }); } catch { throw new Error("No se pudo conectar con la API. Comprueba que esté iniciada."); }
  if (!response.ok) { const reply = await response.json().catch(() => null); throw new ApiError("", response.status, typeof reply?.error === "string" ? reply.error : undefined, reply); }
  const url = URL.createObjectURL(await response.blob()), link = document.createElement("a");
  link.href = url; link.download = response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? name; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function Stepper({ step }: { step: number }) {
  return <ol aria-label="Pasos" className="grid grid-cols-4 gap-1 sm:gap-2">{STEPS.map((name, index) => {
    const state = index + 1 < step ? "done" : index + 1 === step ? "current" : "next";
    return <li key={name} data-step={state} aria-current={state === "current" ? "step" : undefined} className={`flex min-w-0 flex-col items-center gap-1 rounded-2xl px-1 py-2 text-center text-xs font-semibold sm:flex-row sm:justify-center sm:gap-2 sm:text-base ${state === "current" ? "bg-[#E8EFFE] text-[var(--vy-blue-700)]" : "text-[var(--vy-text-muted)]"}`}>
      <span aria-hidden="true" className={`grid size-7 shrink-0 place-items-center rounded-full text-sm ${state === "next" ? "bg-[var(--vy-surface-soft)]" : state === "done" ? "bg-[#ECFDF3] text-[#067647]" : "bg-[var(--vy-blue-600)] text-white"}`}>{state === "done" ? <CheckCircle2 className="size-4" /> : index + 1}</span>{name}</li>;
  })}</ol>;
}
function Choice({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-3 rounded-2xl border border-[var(--vy-border)] p-4"><div className="flex items-start gap-3"><span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#ECFDF3] text-[#067647]"><FileSpreadsheet className="size-6" /></span>
    <div className="min-w-0"><h3 className="font-bold">{title}</h3><p className="text-sm text-[var(--vy-text-muted)]">{detail}</p></div></div><div className="mt-auto flex flex-wrap gap-2">{children}</div></div>;
}
function DetailsBox({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border border-[var(--vy-border)] p-3 text-left"><input type="checkbox" data-update-details checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} className="mt-0.5 size-5 shrink-0" />
    <span className="min-w-0"><span className="block font-semibold">Actualizar también los datos de la ficha</span><span className="block text-sm text-[var(--vy-text-muted)]">Cambia la categoría, marca, descripción, código de barras, garantía y condición de lo que ya tienes. Verás cada cambio antes de confirmar; una celda vacía no borra nada.</span></span></label>;
}
/** F4-3: without this box, a row never takes a product from Inventario to Repuestos, or back. */
function SectionsBox({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border border-[var(--vy-border)] p-3 text-left"><input type="checkbox" data-move-sections checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} className="mt-0.5 size-5 shrink-0" />
    <span className="min-w-0"><span className="block font-semibold">Permitir pasar productos entre Inventario y Repuestos</span><span className="block text-sm text-[var(--vy-text-muted)]">Según la columna «Sección». Un repuesto no se vende ni sale en tu tienda. Sin marcar, una fila con otra sección es un error y no cambia nada.</span></span></label>;
}
function ReviewRow({ row }: { row: Row }) {
  const changes = rowChanges(row), cost = rowCost(row), details = rowDetails(row);
  return <li data-import-row={row.row} data-state={row.errors.length ? "error" : row.done ? "done" : "ok"} className={`grid gap-x-4 gap-y-2 border-b border-[var(--vy-border)] px-3 py-3 last:border-0 sm:px-4 lg:grid-cols-[4rem_minmax(0,1fr)_minmax(0,1.6fr)] ${row.errors.length ? "bg-[#FFFBFA]" : ""}`}>
    <span className="text-sm font-semibold text-[var(--vy-text-muted)]">Fila {row.row}</span>
    <div className="min-w-0"><p className="font-semibold break-words">{row.product || "Sin producto"}{row.variant && <span className="font-normal text-[var(--vy-text-muted)]"> · {row.variant}</span>}</p>{row.sku && <p className="text-sm break-all text-[var(--vy-text-muted)]">SKU {row.sku}</p>}</div>
    <div className="min-w-0 space-y-1.5">
      <p className="flex flex-wrap gap-1.5">{row.done && <Pill tone="muted">Ya aplicada</Pill>}{rowActions(row).map(action => <Pill key={action.text} tone={action.tone}>{action.text}</Pill>)}</p>
      {changes.length > 0 && <p className="text-sm break-words">{changes.join(" · ")}</p>}
      {cost && <p data-import-cost className="text-sm break-words"><strong>Costo {cost.before} → {cost.after}</strong> <span className="text-[var(--vy-text-muted)]">({cost.why})</span></p>}
      {details.length > 0 && <ul data-import-details className="space-y-1 text-sm">{details.map(change => <li key={change.name} className="break-words whitespace-pre-line"><strong>{change.name}:</strong> <span className="text-[var(--vy-text-muted)]">{change.before}</span> → {change.after}</li>)}</ul>}
      {row.errors.map((issue, index) => <p key={`e${index}`} data-import-error className="text-sm font-semibold break-words text-[#B42318]">{issueText(row.row, issue)}</p>)}
      {row.warnings.map((issue, index) => <p key={`w${index}`} data-import-warning className="flex gap-1.5 text-sm break-words text-[#93370D]"><AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" /><span className="min-w-0">{issueText(row.row, issue)}</span></p>)}
    </div>
  </li>;
}

export function ImportPage() {
  const [overview, setOverview] = useState<Overview | null>(null), [loadError, setLoadError] = useState<Failure | null>(null), [nonce, setNonce] = useState(0);
  const [view, setView] = useState<View | null>(null), [read, setRead] = useState<{ name: string; ignored: string[]; hidden: boolean } | null>(null);
  const [busy, setBusy] = useState<"reading" | "checking" | "applying" | "file" | null>(null), [failure, setFailure] = useState<Failure | null>(null);
  const [filter, setFilter] = useState<Filter>("all"), [page, setPage] = useState(1), [accept, setAccept] = useState(false), [content, setContent] = useState<{ name: string; file: ReadFile } | null>(null), [updateDetails, setUpdateDetails] = useState(false), [moveSections, setMoveSections] = useState(false), [discarding, setDiscarding] = useState(false), [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null), title = useRef<HTMLHeadingElement>(null), inFlight = useRef(false), focusTitle = useRef(false);

  const show = useCallback((next: View | null) => { setView(next); setFilter(next?.summary.withErrors ? "errors" : "all"); setPage(1); setAccept(false); setDiscarding(false); focusTitle.current = Boolean(next); }, []);
  // After each render, not in a frame that could come before the title is there.
  useEffect(() => { if (focusTitle.current && title.current) { focusTitle.current = false; title.current.focus(); } });
  useEffect(() => {
    let active = true;
    apiRequest<unknown>("/inventory/imports").then(parseOverview).then(value => { if (!active) return; setOverview(value); setLoadError(null); if (value.current) { setView(value.current); setFilter(value.current.status === "ERRORS" ? "errors" : "all"); } },
      error => { if (active) setLoadError(importFailure(error)); });
    return () => { active = false; };
  }, [nonce]);

  /** One request at a time; a failure is shown in words. */
  async function run(kind: NonNullable<typeof busy>, work: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(kind); setFailure(null);
    try { await work(); } catch (error) { setFailure(importFailure(error)); } finally { inFlight.current = false; setBusy(null); }
  }
  const download = (path: string, name: string) => void run("file", () => saveFile(path, name));
  function upload(file: File | undefined) {
    if (input.current) input.current.value = "";
    if (!file) return;
    void run("reading", async () => {
      let content: ReadFile;
      try { content = await readFile(file); } catch (error) { setFailure({ title: "No pudimos leer el archivo", detail: error instanceof Error ? error.message : "Vuelve a intentarlo." }); return; }
      setBusy("checking"); await check({ name: file.name, file: content }, updateDetails, moveSections);
    });
  }
  async function check(next: { name: string; file: ReadFile }, details: boolean, moves: boolean) {
    try {
      const plan = parsePreview(await apiRequest<unknown>("/inventory/imports/preview", { method: "POST", body: JSON.stringify({ importId: crypto.randomUUID(), rows: next.file.rows, updateDetails: details, ...(moves ? { moveSections: true } : {}) }) }));
      setContent(next); setUpdateDetails(details); setMoveSections(moves); setRead({ name: next.name, ignored: next.file.ignored, hidden: next.file.hidden }); show(plan);
    } catch (error) {
      // Another tab left an import halfway: it is shown, to go on with it.
      if (error instanceof ApiError && error.code === "IMPORT_IN_PROGRESS") { const current = parseOverview(await apiRequest<unknown>("/inventory/imports")); setOverview(current); setRead(null); setContent(null); show(current.current); }
      throw error;
    }
  }
  function confirm() {
    if (!view?.importId) return;
    const path = `/inventory/imports/${view.importId}`;
    void run("applying", async () => {
      let at: View = view;
      try {
        for (const part of view.parts) {
          if (part.status === "APPLIED") continue;
          const applied = parseApplied(await apiRequest<unknown>(`${path}/parts/${part.part}/apply`, { method: "POST", body: JSON.stringify({ planHash: part.planHash, acceptRepeat: accept }) }));
          at = withApplied(at, applied); setView(at);
        }
        focusTitle.current = true;
      } catch (error) {
        // The inventory changed meanwhile: what is left is planned again and confirmed again.
        if (error instanceof ApiError && error.code === "IMPORT_STALE") show(parsePreview(await apiRequest<unknown>(`${path}/review`, { method: "POST", body: "{}" })));
        throw error;
      }
    });
  }
  function discard() {
    if (!view?.importId) return restart();
    const id = view.importId;
    void run("checking", async () => { await apiRequest<unknown>(`/inventory/imports/${id}/discard`, { method: "POST", body: "{}" }); restart(); });
  }
  function restart() { show(null); setRead(null); setContent(null); setUpdateDetails(false); setMoveSections(false); setFailure(null); setNonce(value => value + 1); }

  const finished = view?.status === "APPLIED", partial = view?.status === "PARTIAL", errors = view?.summary.withErrors ?? 0;
  const step = !view ? (overview ? 2 : 1) : finished || busy === "applying" ? 4 : 3, at = view && progress(view);
  const shown = view ? view.rows.filter(FILTERS.find(([key]) => key === filter)![2]) : [], pages = Math.max(1, Math.ceil(shown.length / PAGE)), units = view?.rows.some(row => row.isNew && row.warnings.some(issue => issue.code === "UNITS_BY_IMEI"));
  const failed = failure && <Notice title={failure.title} detail={failure.detail} />;

  return <main className="vy-theme mx-auto w-full max-w-6xl space-y-5 px-4 pb-28 pt-5 sm:px-8 lg:pb-8 lg:pt-4" data-import-page>
    <Link href="/dashboard/inventario" className={ghost}><ArrowLeft aria-hidden="true" className="size-5" />Inventario</Link>
    <div className="flex min-w-0 items-center gap-4">
      <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#EEF4FF,#D6E2FF)] text-[var(--vy-blue-600)] shadow-[0_12px_24px_-16px_rgba(4,80,229,0.7)]"><FileSpreadsheet className="size-7" /></span>
      <div className="min-w-0"><h1 className="text-2xl font-bold tracking-tight text-[var(--vy-text)] sm:text-4xl">Importar / Exportar Excel</h1><p className="text-base text-[var(--vy-text-muted)]">Crea y actualiza muchos productos a la vez, con vista previa.</p></div>
    </div>
    <Stepper step={step} />
    {loadError && <Notice title={loadError.title} detail={loadError.detail}><button type="button" onClick={() => setNonce(value => value + 1)} className={secondary}>Reintentar</button></Notice>}
    {!overview && !loadError && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando…</p>}

    {!view && overview && <>
      <section aria-labelledby="download-title" className={`${card} space-y-4`}>
        <h2 id="download-title" className="text-xl font-bold">1. Descarga un archivo</h2>
        <div className="grid gap-3 md:grid-cols-2">
          <Choice title="Plantilla vacía" detail="Para productos y repuestos nuevos. Trae instrucciones y un ejemplo en la segunda hoja."><button type="button" data-download-template disabled={busy !== null} onClick={() => download("/inventory/imports/template", "plantilla-inventario.xlsx")} className={secondary}><Download aria-hidden="true" className="size-5" />Descargar plantilla vacía</button></Choice>
          <Choice title="Mi inventario" detail={overview.export.variants ? `Para cambiar precios o agregar existencias: ${plural(overview.export.variants, "variante", "variantes")} de ${plural(overview.export.products, "producto", "productos")}.${overview.export.files > 1 ? ` Son ${overview.export.files} archivos, para que puedas volver a subirlos.` : ""}` : "Aún no tienes productos. Empieza con la plantilla vacía."}>
            {overview.export.files > 1 ? Array.from({ length: overview.export.files }, (_, index) => <button key={index} type="button" data-export={index + 1} disabled={busy !== null} onClick={() => download(`/inventory/imports/export?file=${index + 1}`, `mi-inventario-${index + 1}.xlsx`)} className={secondary}><Download aria-hidden="true" className="size-5" />Archivo {index + 1}</button>)
              : <button type="button" data-export="1" disabled={busy !== null || !overview.export.variants} onClick={() => download("/inventory/imports/export", "mi-inventario.xlsx")} className={secondary}><Download aria-hidden="true" className="size-5" />Exportar mi inventario</button>}</Choice>
        </div>
        {overview.previousSheet && <p className="text-sm text-[var(--vy-text-muted)]">¿Usabas la hoja de cálculo de antes? <button type="button" data-previous-sheet disabled={busy !== null} onClick={() => download("/inventory/imports/previous-sheet", "hoja-anterior.xlsx")} className={`min-h-11 font-semibold text-[var(--vy-blue-600)] underline ${focus}`}>Descargar mi hoja anterior</button></p>}
      </section>
      <section aria-labelledby="upload-title" className={`${card} space-y-4`}>
        <h2 id="upload-title" className="text-xl font-bold">2. Súbelo cuando esté listo</h2>
        <div data-drop onDragOver={(event: DragEvent) => { event.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(event: DragEvent) => { event.preventDefault(); setOver(false); upload(event.dataTransfer.files[0]); }}
          className={`grid justify-items-center gap-3 rounded-2xl border-2 border-dashed px-4 py-8 text-center ${over ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : "border-[#A9B5CC]"}`}>
          <Upload aria-hidden="true" className="size-8 text-[var(--vy-blue-600)]" />
          <p className="text-sm text-[var(--vy-text-muted)]">Excel (.xlsx) de hasta 2.000 filas y 5 MB. Primero verás qué hará cada fila: nada cambia hasta que confirmes.</p>
          <input ref={input} id="import-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" aria-label="Archivo de Excel" disabled={busy !== null} onChange={event => upload(event.target.files?.[0])} className="sr-only" />
          <button type="button" data-choose-file disabled={busy !== null} onClick={() => input.current?.click()} className={`${primary} w-full sm:w-auto`}>{busy === "reading" ? "Leyendo el archivo…" : busy === "checking" ? "Revisando las filas…" : "Elegir archivo"}</button>
        </div>
        {overview.export.variants > 0 && <DetailsBox checked={updateDetails} disabled={busy !== null} onChange={setUpdateDetails} />}
        {overview.export.variants > 0 && <SectionsBox checked={moveSections} disabled={busy !== null} onChange={setMoveSections} />}
        <p role="status" className="sr-only">{busy === "reading" ? "Leyendo el archivo" : busy === "checking" ? "Revisando las filas" : busy === "file" ? "Preparando el archivo" : ""}</p>
      </section>
      {failed}
    </>}

    {view && at && <>
      <section aria-labelledby="review-title" data-import-view={view.status} className={`${card} space-y-4`}>
        <div><h2 id="review-title" ref={title} tabIndex={-1} className="flex items-center gap-2 text-xl font-bold outline-none">{finished && <CheckCircle2 aria-hidden="true" className="size-6 shrink-0 text-[#067647]" />}
          {finished ? "Listo, tu inventario está al día" : busy === "applying" ? "Guardando…" : errors ? `Corrige ${rowsText(errors)} y vuelve a subirlo` : view.status === "NOTHING" ? "El archivo no cambia nada" : partial ? "Quedó a medias" : "Revisa antes de confirmar"}</h2>
          {read && !finished && <p className="text-sm break-words text-[var(--vy-text-muted)]">{read.name} · {rowsText(view.summary.rows)}</p>}</div>
        {(partial || busy === "applying") && <div className="space-y-2"><p role="status" data-progress className="font-semibold">{rowsText(at.done)} de {at.total.toLocaleString("es-CO")} listas{at.parts > 1 ? ` · parte ${at.part} de ${at.parts}` : ""}</p>
          <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[#E6EEFF]"><div className="h-full rounded-full bg-[var(--vy-blue-600)]" style={{ width: `${Math.round(at.done / at.total * 100)}%` }} /></div>
          <p className="text-sm text-[var(--vy-text-muted)]">{busy === "applying" ? "No cierres esta página. Si se corta, podrás continuar desde aquí." : "Lo que ya se aplicó queda guardado. Al continuar no se repite nada."}</p></div>}
        {finished ? <><ul data-import-result className="space-y-1 font-semibold">{resultLines(totals(view)).map(line => <li key={line}>{line}</li>)}</ul>{units && <p className="text-sm">Falta registrar los celulares uno por uno con su IMEI, en la ficha de cada producto.</p>}
          <div className="flex flex-wrap gap-3"><Link href="/dashboard/inventario" className={primary}>Ver mi inventario</Link><button type="button" data-again onClick={restart} className={`${secondary} min-h-12`}>Importar otro archivo</button></div></> : <>
          {errors > 0 && <p className="text-sm">No se guardó nada. Corrige en Excel las filas marcadas; las demás ya están bien.</p>}
          {view.status === "NOTHING" && <p className="text-sm">Todas las filas son iguales a lo que ya tienes. Para sumar existencias escribe las unidades en «Stock inicial / Entrada».</p>}
          <dl data-import-summary className={`grid grid-cols-2 gap-2 sm:grid-cols-3 ${view.summary.details ? "lg:grid-cols-7" : "lg:grid-cols-6"}`}>{summaryCards(view.summary).map(entry => <div key={entry.name} className="min-w-0 rounded-2xl bg-[var(--vy-surface-soft)] p-3"><dt className="text-sm text-[var(--vy-text-muted)]">{entry.name}</dt><dd className="text-xl font-bold">{entry.value}</dd>{entry.detail && <dd className="text-sm break-words text-[var(--vy-text-muted)]">{entry.detail}</dd>}</div>)}</dl>
          {(view.summary.newModels.length > 0 || view.summary.newCategories.length > 0) && <div className="space-y-1 text-sm break-words">{view.summary.newCategories.length > 0 && <p><strong>Categorías que se crean:</strong> {namesText(view.summary.newCategories)}.</p>}{view.summary.newModels.length > 0 && <p><strong>Modelos que se crean:</strong> {namesText(view.summary.newModels)}.</p>}</div>}
          {read && (read.ignored.length > 0 || read.hidden) && <div data-import-notes className="space-y-1 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-3 text-sm break-words text-[#7A2E0E]">{read.ignored.length > 0 && <p>No usamos estas columnas porque no son de la plantilla: {namesText(read.ignored)}.</p>}{read.hidden && <p>El archivo tiene filas ocultas o un filtro. También se leyeron.</p>}</div>}
          {content && overview !== null && overview.export.variants > 0 && !partial && busy !== "applying" ? <><DetailsBox checked={view.updateDetails} disabled={busy !== null} onChange={checked => void run("checking", () => check(content, checked, moveSections))} />
              {content.file.rows.some(row => row.values.section) && <SectionsBox checked={moveSections} disabled={busy !== null} onChange={checked => void run("checking", () => check(content, view.updateDetails, checked))} />}</>
            : <>{view.updateDetails && <p className="text-sm">También se actualizan los datos de la ficha.</p>}{view.moveSections && <p className="text-sm">También pasan productos entre Inventario y Repuestos.</p>}</>}
        </>}
      </section>
      {failed}

      {!finished && <section aria-label="Confirmar" className={`${card} space-y-4`}>
        {view.needsRepeatConfirmation && !errors && <div data-import-repeat className="space-y-2 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-4 text-[#7A2E0E]"><p className="font-semibold">{view.repeatedFile ? `Ya importaste este mismo archivo el ${new Date(view.repeatedFile.appliedAt).toLocaleDateString("es-CO", { day: "numeric", month: "long", timeZone: "America/Bogota" })}.` : `${rowsText(view.summary.repeatedEntries)} con unidades que ya entraron por Excel en las últimas 24 horas.`}</p>
          <label className="flex min-h-11 cursor-pointer items-center gap-3"><input type="checkbox" data-accept-repeat checked={accept} disabled={busy !== null} onChange={event => setAccept(event.target.checked)} className="size-5 shrink-0" />Sí, es mercancía nueva: suma las unidades otra vez</label></div>}
        {discarding ? <div role="group" aria-label="Descartar" className="flex flex-wrap items-center gap-3"><p className="w-full text-sm">{partial ? "Se olvidan las filas que faltan. Lo que ya se aplicó queda en tu inventario." : "Se olvida esta revisión. Tu inventario no cambia."}</p><button type="button" data-discard-confirm disabled={busy !== null} onClick={discard} className={`${primary} !bg-[#B42318] !shadow-none hover:!bg-[#912018]`}>{partial ? "Descartar lo que falta" : "Descartar"}</button><button type="button" disabled={busy !== null} onClick={() => setDiscarding(false)} className={`${secondary} min-h-12`}>Volver</button></div>
          : <div className="flex flex-wrap gap-3">
            {errors || view.status === "NOTHING" ? <button type="button" data-again disabled={busy !== null} onClick={discard} className={`${primary} w-full sm:w-auto`}>{partial ? "Descartar lo que falta y subir otro" : "Subir otro archivo"}</button>
              : <button type="button" data-confirm disabled={busy !== null || (view.needsRepeatConfirmation && !accept)} onClick={confirm} className={`${primary} w-full sm:w-auto`}>{busy === "applying" ? "Guardando…" : partial ? `Continuar con ${rowsText(at.total - at.done)}` : `Confirmar ${rowsText(at.total)}`}</button>}
            {partial && <button type="button" data-pending disabled={busy !== null} onClick={() => download(`/inventory/imports/${view.importId}/pending`, "filas-por-importar.xlsx")} className={`${secondary} min-h-12`}><Download aria-hidden="true" className="size-5" />Descargar las filas que faltan</button>}
            {!errors && view.status !== "NOTHING" && <button type="button" data-discard disabled={busy !== null} onClick={() => setDiscarding(true)} className={`${secondary} min-h-12`}>Descartar</button>}
            {errors > 0 && partial && <p className="w-full text-sm">Tu inventario cambió y estas filas ya no se pueden aplicar así. Descárgalas, corrígelas y súbelas de nuevo.</p>}
          </div>}
      </section>}

      {!finished && <section aria-label="Filas del archivo" className={`${card} !px-0 !pb-0 sm:!px-0`}>
        <div role="group" aria-label="Mostrar" className="flex gap-2 overflow-x-auto px-4 pb-3 sm:flex-wrap sm:px-6">{FILTERS.map(([key, name, matches]) => { const count = view.rows.filter(matches).length; return count || key === "all" ? <button key={key} type="button" data-filter={key} aria-pressed={filter === key} onClick={() => { setFilter(key); setPage(1); }}
          className={`min-h-11 shrink-0 rounded-xl border px-3 text-sm font-semibold ${filter === key ? "border-[var(--vy-blue-600)] bg-[#E8EFFE] text-[var(--vy-blue-700)]" : "border-[var(--vy-border)] text-[var(--vy-text-muted)]"} ${focus}`}>{name} ({count.toLocaleString("es-CO")})</button> : null; })}</div>
        <ul aria-label="Filas" className="border-t border-[var(--vy-border)]">{shown.slice((page - 1) * PAGE, page * PAGE).map(row => <ReviewRow key={row.row} row={row} />)}</ul>
        {pages > 1 && <div className="flex items-center justify-between gap-3 border-t border-[var(--vy-border)] px-4 py-3"><button type="button" disabled={page === 1} onClick={() => setPage(page - 1)} className={secondary}>Anteriores</button><p className="text-sm">Página {page} de {pages}</p><button type="button" disabled={page === pages} onClick={() => setPage(page + 1)} className={secondary}>Siguientes</button></div>}
      </section>}
    </>}
  </main>;
}
