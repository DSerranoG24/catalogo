"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { formatAmountInput } from "@/lib/expenses-ui.mjs";
import type { Kind } from "@/lib/inventory-v2-ui.mjs";
import { QUICK_MAX, editListRow, listRow, listSku, overflowText, ownValues, pasteIntoList, pasteMakesRows, applyColumns, columnAs, type ColumnRole, type Common, type ListRow, type PastedColumns } from "@/lib/inventory-quick-ui.mjs";
import type { FormModel } from "@/lib/quick-models-ui.mjs";
import { ModelsField } from "./quick-models";
import { field, focus, ghost, label } from "./shared";

const COLUMN_TEXTS: [ColumnRole, string][] = [["sku", "Código"], ["initialStock", "Stock"], ["models", "También sirve para"]];
type Cell = "name" | "sku" | "initialStock" | "price" | "cost" | "minimumStock" | "barcode";
const small = `min-h-11 w-full min-w-0 rounded-xl border border-[var(--vy-field-border)] bg-white px-2.5 text-[var(--vy-text)] ${focus}`;

/**
 * I-9 (docs/inventory-v2-contract.md, 9.14): «Lista de variantes». One attribute for every row and, per row, the name, the code
 * (empty: the automatic SKU) and the initial stock. Several lines pasted in a name make one row per line (tabs: name, code, stock);
 * I-10b (9.16): and «También sirve para», with the chips and «Agregar modelo» of the ficha; a pasted column can be the models.
 * Enter goes to the same cell of the next row (and adds one at the end); «Más» opens price, cost, minimum and barcode of that row.
 */
export function VariantList({ rows, onRowsChange, kind, attributeName, onAttributeNameChange, common, errors, failedSkus, forAll, failedModels, onReplaceModel, part = false }: {
  /** F4-3: without sale price. */ part?: boolean;
  rows: ListRow[]; onRowsChange: (update: (rows: ListRow[]) => ListRow[]) => void; kind: Kind; attributeName: string; onAttributeNameChange: (name: string) => void;
  common: Common; errors: Record<string, string[]>; failedSkus: { skus: Set<string>; reason: string };
  forAll: FormModel[]; failedModels: Set<string>; onReplaceModel: (key: string, model: FormModel) => void;
}) {
  const [open, setOpen] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  // What each pasted column is: two columns (the second is the code unless the owner says otherwise) or one with the models.
  const [columns, setColumns] = useState<PastedColumns | null>(null);
  // The cell to focus once its row exists (after Enter on the last row or «Agregar fila»).
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null);
  const showStock = kind === "QUANTITY", showMinimum = kind !== "SERVICE";
  const attribute = attributeName.trim() || "Variante";
  const grid = showStock ? "lg:grid-cols-[1.5rem_minmax(9rem,1.3fr)_minmax(8rem,1fr)_5.5rem_minmax(13rem,1.7fr)_8rem_2.75rem]" : "lg:grid-cols-[1.5rem_minmax(9rem,1.3fr)_minmax(8rem,1fr)_minmax(13rem,1.7fr)_8rem_2.75rem]";

  const focusCell = (id: string) => {
    const input = document.getElementById(id);
    if (!(input instanceof HTMLInputElement)) return false;
    input.focus(); input.select(); return true;
  };
  useEffect(() => { if (focusRequest) focusCell(focusRequest.id); }, [focusRequest]);

  const edit = (key: string, cell: Cell, value: string) => onRowsChange(current => editListRow(current, key, cell, value));
  function addRow() { onRowsChange(current => current.length >= QUICK_MAX ? current : [...current, listRow(common)]); setFocusRequest({ id: `list-${rows.length}-name` }); }
  // Enter: the same cell of the next row; at the end, a new row (up to the limit). Never sends the form.
  function onEnter(event: React.KeyboardEvent<HTMLInputElement>, index: number, cell: Cell) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    nextRow(index, cell);
  }
  function nextRow(index: number, cell: Cell | "models") {
    if (index + 1 < rows.length) { focusCell(`list-${index + 1}-${cell}`); return; }
    if (rows.length >= QUICK_MAX) { setNotice(`El máximo es ${QUICK_MAX} variantes por operación.`); return; }
    onRowsChange(current => [...current, listRow(common)]);
    setFocusRequest({ id: `list-${index + 1}-${cell}` });
  }
  function onPaste(event: React.ClipboardEvent<HTMLInputElement>, index: number) {
    const text = event.clipboardData.getData("text/plain");
    if (!pasteMakesRows(text)) return;
    event.preventDefault();
    const result = pasteIntoList(rows, index, text, common);
    onRowsChange(() => result.rows);
    setColumns(result.columns);
    setNotice(result.overflow ? overflowText(result.pasted, result.overflow) : `Se ${result.pasted === 1 ? "pegó 1 fila" : `pegaron ${result.pasted} filas`}.`);
  }
  const money = (row: ListRow, cell: "price" | "cost", value: string, inputType: string) => formatAmountInput(value, value.length, row[cell], inputType).value;

  return <div data-variant-list className="space-y-3">
    <div className="grid gap-2 sm:grid-cols-[minmax(10rem,16rem)_1fr] sm:items-end">
      <label htmlFor="list-attribute" className={label}>Nombre del atributo<input id="list-attribute" maxLength={40} value={attributeName} onChange={e => onAttributeNameChange(e.target.value)} placeholder="Modelo" className={field} /></label>
      <p className="text-sm text-[var(--vy-text-muted)]">Uno para todas las filas: por ejemplo, Modelo, Diseño o Color. Puedes pegar una columna o varias desde Excel en la primera celda; una puede traer los modelos para los que también sirve, separados por coma.</p>
    </div>
    <div aria-hidden="true" className={`hidden gap-2 px-2 text-xs font-semibold uppercase tracking-wide text-[var(--vy-text-muted)] lg:grid ${grid}`}>
      <span>#</span><span>{attribute}</span><span>Código (opcional)</span>{showStock && <span>Stock inicial</span>}<span>También sirve para (opcional)</span><span /><span />
    </div>
    <ol className="space-y-2">{rows.map((row, index) => {
      const problems = errors[row.key] ?? [];
      const sku = listSku(row).toUpperCase(), failed = sku !== "" && failedSkus.skus.has(sku);
      const skuProblem = failed ? (failedSkus.reason === "REPEATED" ? "Código repetido en la lista." : "Ese código ya existe en tu inventario.") : null;
      const all = skuProblem && !problems.includes(skuProblem) ? [...problems, skuProblem] : problems;
      const title = row.name.trim() || `fila ${index + 1}`;
      const expanded = open.includes(row.key);
      const input = (cell: Cell, text: string, extra: Record<string, unknown> = {}) => ({
        id: `list-${index}-${cell}`, "aria-label": `${text} de ${title}`, onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => onEnter(event, index, cell),
        "aria-invalid": all.length ? true : undefined, "aria-describedby": all.length ? `list-${index}-errors` : undefined, ...extra,
      });
      return <li key={row.key} data-list-row={index} className={`rounded-2xl border p-3 lg:rounded-xl lg:p-2 ${all.length ? "border-[#F4C7C2] bg-[#FFFBFA]" : "border-[var(--vy-border)]"}`}>
        <div className={`grid grid-cols-2 gap-2 lg:items-start ${grid}`}>
          <span aria-hidden="true" className="hidden text-sm text-[var(--vy-text-muted)] lg:block lg:pt-3">{index + 1}</span>
          <label htmlFor={`list-${index}-name`} className="col-span-2 grid min-w-0 gap-1 text-xs font-medium lg:col-span-1"><span className="lg:sr-only">{attribute} {index + 1}</span>
            <input {...input("name", attribute)} maxLength={80} value={row.name} onChange={e => edit(row.key, "name", e.target.value)} onPaste={e => onPaste(e, index)}
              placeholder={index === 0 ? "IP 17 Pro Max" : ""} autoComplete="off" className={small} /></label>
          <label htmlFor={`list-${index}-sku`} className={`grid min-w-0 gap-1 text-xs font-medium ${showStock ? "" : "col-span-2 lg:col-span-1"}`}><span className="lg:sr-only">Código (opcional)</span>
            <input {...input("sku", "Código", { "data-suggested": row.suggested || undefined })} maxLength={80} value={row.sku} onChange={e => edit(row.key, "sku", e.target.value)}
              placeholder={row.suggested ? `${row.suggested} (automático)` : "Automático"} autoComplete="off" className={`${small} uppercase placeholder:normal-case`} /></label>
          {showStock && <label htmlFor={`list-${index}-initialStock`} className="grid min-w-0 gap-1 text-xs font-medium"><span className="lg:sr-only">Stock inicial</span>
            <input {...input("initialStock", "Stock inicial")} inputMode="numeric" maxLength={9} value={row.initialStock} onChange={e => edit(row.key, "initialStock", e.target.value)} placeholder="0" className={small} /></label>}
          <div className="col-span-2 min-w-0 lg:col-span-1"><ModelsField id={`list-${index}-models`} compact label="También sirve para (opcional)" name={`También sirve para: ${title}`} models={row.models} alsoForAll={forAll} failedIds={failedModels}
            onChange={update => onRowsChange(current => current.map(other => other.key === row.key ? { ...other, models: update(other.models) } : other))} onReplace={onReplaceModel} onEmptyEnter={() => nextRow(index, "models")} /></div>
          <button type="button" data-list-more={index} aria-expanded={expanded} aria-controls={`list-${index}-more`} onClick={() => setOpen(current => expanded ? current.filter(key => key !== row.key) : [...current, row.key])}
            className={`${ghost} min-h-11 justify-center whitespace-nowrap px-2 ${ownValues(row) ? "text-[var(--vy-blue-700)]" : ""}`}>
            {ownValues(row) ? "Más · propios" : "Más"}<ChevronDown aria-hidden="true" className={`size-4 transition-transform ${expanded ? "rotate-180" : ""}`} /></button>
          <button type="button" data-list-remove={index} aria-label={`Quitar la fila ${title}`} disabled={rows.length === 1}
            onClick={() => { onRowsChange(current => current.filter(other => other.key !== row.key)); setOpen(current => current.filter(key => key !== row.key)); }}
            className={`grid size-11 place-items-center justify-self-end rounded-xl text-[#B42318] hover:bg-[#FEF3F2] disabled:text-[var(--vy-text-subtle)] ${focus}`}><Trash2 aria-hidden="true" className="size-5" /></button>
        </div>
        {expanded && <div id={`list-${index}-more`} data-list-own={index} className={`mt-2 grid gap-2 border-t border-[var(--vy-border)] pt-2 ${showMinimum && !part ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-2 lg:grid-cols-3"}`}>
          {!part && <label htmlFor={`list-${index}-price`} className="grid min-w-0 gap-1 text-xs font-medium">Precio propio
            <input {...input("price", "Precio")} inputMode="numeric" maxLength={17} value={row.price} onChange={e => edit(row.key, "price", money(row, "price", e.target.value, (e.nativeEvent as InputEvent).inputType))}
              className={`${small} ${row.touched.includes("price") ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : ""}`} /></label>}
          <label htmlFor={`list-${index}-cost`} className="grid min-w-0 gap-1 text-xs font-medium">Costo propio
            <input {...input("cost", "Costo")} inputMode="numeric" maxLength={17} value={row.cost} onChange={e => edit(row.key, "cost", money(row, "cost", e.target.value, (e.nativeEvent as InputEvent).inputType))}
              className={`${small} ${row.touched.includes("cost") ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : ""}`} /></label>
          {showMinimum && <label htmlFor={`list-${index}-minimumStock`} className="grid min-w-0 gap-1 text-xs font-medium">Mínimo propio
            <input {...input("minimumStock", "Mínimo")} inputMode="numeric" maxLength={9} value={row.minimumStock} onChange={e => edit(row.key, "minimumStock", e.target.value)}
              className={`${small} ${row.touched.includes("minimumStock") ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : ""}`} /></label>}
          <label htmlFor={`list-${index}-barcode`} className="grid min-w-0 gap-1 text-xs font-medium">Código de barras
            <input {...input("barcode", "Código de barras")} maxLength={64} value={row.barcode} onChange={e => edit(row.key, "barcode", e.target.value)} placeholder="Opcional" className={small} /></label>
          <p className="col-span-full text-xs text-[var(--vy-text-muted)]">Lo que cambies aquí deja de seguir los valores para todas.</p>
        </div>}
        {all.length > 0 && <ul id={`list-${index}-errors`} data-list-errors={index} className="mt-1 text-xs font-semibold text-[#B42318]">{all.map(problem => <li key={problem}>{problem}</li>)}</ul>}
      </li>;
    })}</ol>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" data-list-add onClick={addRow} disabled={rows.length >= QUICK_MAX} className={ghost}><Plus aria-hidden="true" className="size-4" />Agregar fila</button>
      <span className="text-sm text-[var(--vy-text-muted)]">{rows.length} de {QUICK_MAX} filas · Enter pasa a la fila siguiente</span>
    </div>
    {notice && <p role="status" data-list-notice className="text-sm font-semibold text-[var(--vy-text)]">{notice}</p>}
    {columns && columns.roles.map((role, at) => <p key={at} data-paste-column={at + 2} className="flex flex-wrap items-center gap-1.5 text-sm"><span id={`paste-column-${at}`}>La {at + 2}.ª columna es:</span>
      {COLUMN_TEXTS.filter(([as]) => showStock || as !== "initialStock").map(([as, text]) =>
        <button key={as} type="button" data-column-as={as} aria-pressed={role === as} aria-describedby={`paste-column-${at}`} onClick={() => { const next = columnAs(columns, at, as); onRowsChange(current => applyColumns(current, next)); setColumns(next); }}
          className={`min-h-9 rounded-full border px-2.5 font-semibold ${focus} ${role === as ? "border-[var(--vy-blue-600)] bg-[#E8EFFE] text-[var(--vy-blue-700)]" : "border-[var(--vy-border)] bg-white"}`}>{text}</button>)}</p>)}
  </div>;
}
