"use client";

import { useEffect, useMemo, useState } from "react";
import { ImagePlus, Plus, Trash2, X } from "lucide-react";
import { apiRequest } from "@/lib/api";
import { AmountInput, Sheet, panelSelect } from "@/components/expenses/Sheet";
import { formatPesos } from "@/lib/pos-ui.mjs";
import { formatAmountInput } from "@/lib/expenses-ui.mjs";
import { CONDITIONS, variantLabel, type Category, type Condition, type Kind, type Product } from "@/lib/inventory-v2-ui.mjs";
import { PhotoError } from "@/lib/photo-compress.mjs";
import { uploadProductPhoto } from "@/lib/photo-upload";
import { ATTRIBUTES_MAX, PHOTO_NOTICE, PHOTOS_MAX, QUICK_MAX, applyCommonToAll, applyListSuggestions, applySkuSuggestions, buildRows, commonFromVariant, createdMessage, defaultWarranty, editRow,
  existingNames, listAttributeOf, listRequest, listRow, listSkuRows, parseQuickResult, quickRequest, quickSummary, renameRepeated, repeatedAttributeText, setCommon, skuRows, summaryText,
  valuesOfAttribute, blankRow, type AttributeDraft, type Common, type CommonField, type ListRow, type QuickRow } from "@/lib/inventory-quick-ui.mjs";
import { field, focus, ghost, label, primary, secondary, useInventoryCommand } from "./shared";
import { MODELS_MAX, RESOLVE_MAX, modelsProblem, applyResolved, localProposal, foldName, modelsSummary, modelsSummaryText, newModelsText, parseResolvedModels, replaceModel, textsToCheck, type FormModel, type ResolvedModels } from "@/lib/quick-models-ui.mjs";
import { VariantList } from "./quick-list";
import { ModelsField } from "./quick-models";

const COMMON_LABELS: Record<CommonField, string> = { price: "precio", cost: "costo", minimumStock: "stock mínimo", initialStock: "stock inicial" };
// F4-7 (D12): no «Servicio» here; a service is a «Servicio rápido» of Vender or an order of Servicio técnico. The ones created before are still read.
const KIND_OPTIONS = [["QUANTITY", "Por cantidad", "Accesorios y repuestos: cuentas unidades."], ["UNIT", "Por unidad (IMEI)", "Celulares: cada equipo con su IMEI."]] as const;
const emptyCommon = (kind: Kind): Common => ({ price: "", cost: "", minimumStock: "0", initialStock: "0", warrantyDays: String(defaultWarranty(kind, "NEW")), condition: "NEW" });
type VariantMode = "list" | "combine";
const MODE_OPTIONS = [["list", "Lista de variantes", "Una fila por variante, con su código y su stock: forros por modelo, colores…"],
  ["combine", "Combinar atributos", "Todas las combinaciones de dos o tres atributos, como Color × Capacidad."]] as const;
const signature = (rows: ListRow[]) => JSON.stringify(rows.map(row => [row.key, row.attributes, row.sku.trim().toUpperCase()]));
const small = `min-h-11 w-full min-w-0 rounded-xl border border-[var(--vy-field-border)] bg-white px-2.5 text-[var(--vy-text)] ${focus}`;

/**
 * I-8b (docs/inventory-v2-contract.md, 9.11): «Nuevo producto» with quick variants, and «Agregar variantes» to an existing one with the
 * same form. The common values are copied to each row; a row can be changed or removed before saving; everything is saved in one
 * operation. Photos (new product only) are the general ones of the product (I-8a).
 * I-9 (9.14): «Lista de variantes» by default (one attribute, a row per variant with its code and stock, up to 100); combining
 * attributes is the advanced mode, chosen on purpose, and two attributes with the same name are not combined until the owner says so.
 */
export function QuickProductSheet({ open, onOpenChange, categories, product = null, part = false, onDone }: {
  /** F4-3: a spare part: by quantity and without sale price. */ part?: boolean;
  open: boolean; onOpenChange: (open: boolean) => void; categories: Category[]; product?: Product | null;
  onDone: (productId: string, kind: Kind, message: string, firstVariantId: string | null) => void;
}) {
  const mode = product ? "add" : "new";
  const [kind, setKind] = useState<Kind>(product?.kind ?? "QUANTITY");
  const [name, setName] = useState(""), [categoryId, setCategoryId] = useState(""), [brand, setBrand] = useState(""), [description, setDescription] = useState("");
  const [common, setCommonState] = useState<Common>(() => product?.variants[0] ? commonFromVariant(product.variants[0]) : emptyCommon("QUANTITY"));
  const [copyFrom, setCopyFrom] = useState(product?.variants[0]?.id ?? "");
  const [warrantyTyped, setWarrantyTyped] = useState(false);
  const [attributes, setAttributes] = useState<AttributeDraft[]>(() => {
    const names = product?.variants.find(variant => variant.attributes.length)?.attributes.map(pair => pair.name) ?? ["Diseño"];
    return names.map(attributeName => ({ name: attributeName, values: "" }));
  });
  const [rows, setRows] = useState<QuickRow[]>(() => buildRows([], [], common).rows);
  const [variantMode, setVariantMode] = useState<VariantMode>("list");
  const [attributeName, setAttributeName] = useState(() => listAttributeOf(product));
  const [listRows, setListRows] = useState<ListRow[]>(() => [listRow(common), listRow(common), listRow(common)]);
  const [removed, setRemoved] = useState<string[]>([]);
  // I-10b: «Todas sirven también para», for the list and for the combinations. `unchecked`: the account's models could not be read.
  const [forAll, setForAll] = useState<FormModel[]>([]), [unchecked, setUnchecked] = useState(false);
  const [question, setQuestion] = useState<{ field: CommonField; value: string; differing: number } | null>(null);
  // The errors show after the first attempt and follow the form from then on (a fixed field stops being marked).
  const [tried, setTried] = useState(false);
  const [files, setFiles] = useState<File[]>([]), [photoError, setPhotoError] = useState("");
  const command = useInventoryCommand();
  const generated = useMemo(() => buildRows(attributes, rows, common, removed), [attributes, rows, common, removed]);
  const referenceName = product?.name ?? name.trim();
  const combineRequest = useMemo(() => quickRequest({ mode, kind, name, categoryId, brand, description, attributes, common, rows, forAll, part }), [mode, kind, name, categoryId, brand, description, attributes, common, rows, forAll, part]);
  const existing = useMemo(() => existingNames(product), [product]);
  const list = useMemo(() => listRequest({ mode, kind, name, categoryId, brand, description, attributeName, common, rows: listRows, existing, referenceName: product?.name ?? "", forAll, part }),
    [mode, kind, name, categoryId, brand, description, attributeName, common, listRows, existing, product, forAll, part]);
  const isList = variantMode === "list";
  const request = isList ? list : combineRequest;
  const summary = isList ? list.summary : quickSummary(rows, kind);
  const modelCounts = useMemo(() => modelsSummary(isList ? list.variants.map(row => row.models) : rows.map(() => []), forAll), [isList, list, rows, forAll]);
  const forAllProblem = modelsProblem(forAll);
  const count = isList ? list.variants.length : rows.length;
  const errors = tried ? request.errors : [], rowErrors: Record<string, string[]> = tried ? request.rowErrors : {};
  // I-9: the list is checked while typing; a row without a name or a code not suggested yet is marked only after trying to save.
  const listErrors = useMemo(() => {
    const merged: Record<string, string[]> = { ...list.rowErrors };
    if (tried) for (const [key, problems] of Object.entries(list.pending)) merged[key] = [...(merged[key] ?? []), ...problems];
    return merged;
  }, [list, tried]);

  function regenerate(nextAttributes: AttributeDraft[], nextRemoved = removed) {
    setAttributes(nextAttributes);
    setRows(current => buildRows(nextAttributes, current, common, nextRemoved).rows);
  }
  function changeCommon(fieldName: CommonField, value: string) {
    setCommonState(current => ({ ...current, [fieldName]: value }));
    const result = setCommon(rows, fieldName, value);
    setRows(result.rows);
    // The list takes price, cost and minimum (its initial stock is a column of its own).
    const listed = fieldName === "initialStock" ? { rows: listRows, differing: 0 } : setCommon(listRows, fieldName, value) as { rows: ListRow[]; differing: number };
    setListRows(listed.rows);
    const differing = isList ? listed.differing : result.differing;
    setQuestion(differing ? { field: fieldName, value, differing } : null);
  }
  function applyToAll(fieldName: CommonField, value: string) {
    if (isList) setListRows(current => applyCommonToAll(current, fieldName, value) as ListRow[]);
    else setRows(current => applyCommonToAll(current, fieldName, value));
  }
  // «Usar la lista» from the warning of a repeated attribute: its values become rows of the list, with that attribute name.
  function switchToList(repeated: string) {
    const values = valuesOfAttribute(attributes, repeated);
    setAttributeName(repeated);
    setListRows(current => {
      const kept = current.filter(row => !blankRow(row));
      const known = new Set(kept.map(row => row.name.trim().toLocaleLowerCase("es")));
      const added = values.filter(value => !known.has(value.toLocaleLowerCase("es"))).map(value => listRow(common, { name: value }));
      const next = [...kept, ...added].slice(0, QUICK_MAX);
      return next.length ? next : [listRow(common)];
    });
    setVariantMode("list"); setQuestion(null);
  }
  function changeKind(next: Kind) {
    setKind(next);
    if (!warrantyTyped) setCommonState(current => ({ ...current, warrantyDays: String(defaultWarranty(next, current.condition)) }));
  }
  function changeCondition(next: Condition) {
    setCommonState(current => ({ ...current, condition: next, warrantyDays: warrantyTyped ? current.warrantyDays : String(defaultWarranty(kind, next)) }));
  }
  function copyValues(variantId: string) {
    setCopyFrom(variantId);
    const variant = product?.variants.find(row => row.id === variantId);
    if (!variant) return;
    const next = commonFromVariant(variant);
    setCommonState(next); setWarrantyTyped(true); setQuestion(null);
    setRows(current => (["price", "cost", "minimumStock", "initialStock"] as CommonField[]).reduce((list, key) => setCommon(list, key, next[key]).rows, current));
    setListRows(current => (["price", "cost", "minimumStock"] as CommonField[]).reduce((list, key) => setCommon(list, key, next[key]).rows as ListRow[], current));
  }

  // SKU suggestions from the server: the rows without a SKU typed by hand get a free one; a typed one is checked. Applied only if the
  // rows are still the same ones.
  const skuKey = JSON.stringify([referenceName, rows.map(row => [row.key, row.skuEdited ? row.sku.trim().toUpperCase() : null])]);
  useEffect(() => {
    if (!open || !referenceName || !rows.length || isList) return;
    let active = true;
    const timer = setTimeout(() => {
      const keys = rows.map(row => row.key).join("|");
      apiRequest<unknown>("/inventory/skus/suggest", { method: "POST", body: JSON.stringify({ name: referenceName, rows: skuRows(rows) }) }).then(
        reply => { if (active) setRows(current => current.map(row => row.key).join("|") === keys ? applySkuSuggestions(current, reply) : current); },
        () => undefined); // Without suggestions (an older API, no connection) the SKU is typed by hand; saving checks it again.
    }, 350);
    return () => { active = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- skuKey is what the suggestion depends on.
  }, [open, skuKey, isList]);

  // I-9: the same suggestions for the list. A row with a code typed is checked (taken in the account); the others show the automatic
  // code they will be saved with. Applied only if the rows are still the same ones.
  const listKey = JSON.stringify([referenceName, signature(list.variants)]);
  useEffect(() => {
    if (!open || !referenceName || !list.variants.length || list.variants.length > QUICK_MAX || !isList) return;
    let active = true;
    const sent = list.variants, sentKey = signature(sent);
    const timer = setTimeout(() => {
      apiRequest<unknown>("/inventory/skus/suggest", { method: "POST", body: JSON.stringify({ name: referenceName, rows: listSkuRows(sent) }) }).then(
        reply => { if (active) setListRows(current => signature(listRequest({ mode, kind, attributeName, common, rows: current }).variants) === sentKey ? applyListSuggestions(current, sent, reply) : current); },
        () => undefined);
    }, 350);
    return () => { active = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- listKey is what the suggestion depends on.
  }, [open, listKey, isList]);

  // I-10b: the names pasted, and the ones created with another brand, are looked up among the account's models: so the summary says which
  // are new and nothing is duplicated. Without an answer (no connection) the first word is the brand; the creation checks them again.
  const toCheck = textsToCheck([forAll, ...listRows.map(row => row.models)]);
  const checkKey = JSON.stringify(toCheck);
  useEffect(() => {
    if (!open || !toCheck.length) return;
    let active = true;
    const apply = (answers: ResolvedModels) => {
      setForAll(current => applyResolved(current, answers));
      setListRows(current => current.map(row => { const models = applyResolved(row.models, answers); return models === row.models ? row : { ...row, models }; }));
    };
    void (async () => {
      const answers: ResolvedModels = new Map(); let failed = false;
      for (let start = 0; start < toCheck.length; start += RESOLVE_MAX) {
        const part = toCheck.slice(start, start + RESOLVE_MAX);
        try { parseResolvedModels(await apiRequest<unknown>("/inventory/device-models/resolve", { method: "POST", body: JSON.stringify({ names: part }) }), part).forEach((answer, key) => answers.set(key, answer)); }
        catch { failed = true; for (const text of part) answers.set(foldName(text), { model: null, proposal: localProposal(text) }); }
        if (!active) return;
      }
      setUnchecked(failed); apply(answers);
    })();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checkKey is what is asked.
  }, [open, checkKey]);
  function replaceEverywhere(key: string, model: FormModel) {
    setForAll(current => replaceModel(current, key, model));
    setListRows(current => current.map(row => { const models = replaceModel(row.models, key, model); return models === row.models ? row : { ...row, models }; }));
  }

  // A SKU the server found repeated or taken (SKU_REPEATED, SKU_TAKEN with `skus`) marks its rows until the next attempt.
  const failure = command.failure;
  const failedSkus = useMemo(() => {
    const details = (failure?.details ?? {}) as { skus?: unknown };
    const list = failure && (failure.code === "SKU_TAKEN" || failure.code === "SKU_REPEATED") && Array.isArray(details.skus) ? details.skus.filter((sku): sku is string => typeof sku === "string") : [];
    return { skus: new Set(list), reason: failure?.code === "SKU_REPEATED" ? "REPEATED" : "TAKEN" };
  }, [failure]);

  // I-10b: the models the server did not find or that are out of use (MODEL_NOT_FOUND, DEVICE_RETIRED with `modelIds`) are marked too.
  const failedModels = useMemo(() => {
    const ids = (failure?.details as { modelIds?: unknown } | undefined)?.modelIds;
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  }, [failure]);

  // I-8a: the photos go to «Fotos para todas las variantes», in the order chosen (the first is the main one). Each file has its own
  // operation: a retry does not duplicate it.
  async function attachPhotos(productId: string) {
    for (const file of files) await uploadProductPhoto(`/inventory/products/${productId}/images`, file, { operationId: crypto.randomUUID(), requestId: crypto.randomUUID() });
  }
  function submit() {
    setTried(true);
    if (!request.body) return;
    void command.send({ action: mode === "new" ? "quickCreate" : "variantsBulk", resourceId: product?.id ?? "new", path: mode === "new" ? "/inventory/products/quick" : `/inventory/products/${product!.id}/variants/bulk`,
      label: mode === "new" ? (part ? "Creando repuesto…" : "Creando producto…") : "Agregando variantes…", body: request.body }, async reply => {
      const created = parseQuickResult(reply);
      let message = createdMessage(kind, created.totals, mode, created.compatibilities, part);
      if (files.length) {
        try { await attachPhotos(created.productId); }
        catch (cause) { message = `${message} No se pudo subir la foto: súbela desde la ficha del producto.${cause instanceof PhotoError ? ` ${cause.message}` : ""}`; }
      }
      onDone(created.productId, kind, message, created.variantIds[0] ?? null);
    });
  }

  const tooMany = !isList && generated.tooMany;
  const repeated = !isList ? generated.repeated ?? null : null;
  const showStock = kind === "QUANTITY", showMinimum = kind !== "SERVICE";
  const rowGrid = `grid gap-2 ${part ? "lg:grid-cols-[minmax(9rem,1.3fr)_repeat(3,minmax(5.5rem,0.8fr))_minmax(9rem,1.3fr)_minmax(7rem,1fr)_2.75rem]" : showStock ? "lg:grid-cols-[minmax(9rem,1.3fr)_repeat(4,minmax(5.5rem,0.8fr))_minmax(9rem,1.3fr)_minmax(7rem,1fr)_2.75rem]" : showMinimum
    ? "lg:grid-cols-[minmax(9rem,1.3fr)_repeat(3,minmax(5.5rem,0.8fr))_minmax(9rem,1.3fr)_minmax(7rem,1fr)_2.75rem]" : "lg:grid-cols-[minmax(9rem,1.3fr)_repeat(2,minmax(5.5rem,0.8fr))_minmax(9rem,1.3fr)_minmax(7rem,1fr)_2.75rem]"} lg:items-start`;
  return <Sheet wide open={open} onOpenChange={onOpenChange} title={mode === "new" ? (part ? "Nuevo repuesto" : "Nuevo producto") : `Agregar variantes · ${product!.name}`}
    description={mode === "new" ? "Escribe los valores una vez para todas las variantes y ajusta cada fila antes de guardar." : "Las variantes nuevas copian los valores comunes; después cada una es independiente."}>
    <form {...(mode === "new" ? { "data-new-product": "" } : { "data-add-variants": "" })} onSubmit={event => { event.preventDefault(); submit(); }} className="space-y-5">
      {mode === "new" && <>
        {!part && <fieldset className="grid gap-2 sm:grid-cols-2"><legend className="mb-1 text-sm font-bold">¿Cómo se controla?</legend>
          {KIND_OPTIONS.map(([value, title, hint]) =>
            <label key={value} data-kind-option={value} className={`flex min-h-14 cursor-pointer items-start gap-2 rounded-2xl border p-3 text-sm ${kind === value ? "border-[var(--vy-blue-600)] bg-[#E8EFFE]" : "border-[var(--vy-border)] bg-white"}`}>
              <input type="radio" name="new-product-kind" value={value} checked={kind === value} onChange={() => changeKind(value)} className="mt-0.5 size-4" />
              <span><span className="block font-semibold">{title}</span><span className="block text-[var(--vy-text-muted)]">{hint}</span></span></label>)}
          <p data-service-retired className="text-sm text-[var(--vy-text-muted)] sm:col-span-2">Los servicios se registran en Servicio técnico.</p>
        </fieldset>}
        {part && <p data-part-note className="rounded-2xl bg-[#E8EFFE] p-3 text-sm text-[var(--vy-blue-700)]">Los repuestos se usan en tus órdenes de servicio. No se venden sueltos, no salen en Vender ni en tu tienda, y no llevan precio de venta.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label htmlFor="new-product-name" className={`${label} sm:col-span-2`}>Nombre del {part ? "repuesto" : "producto"}<input id="new-product-name" maxLength={160} value={name} onChange={e => setName(e.target.value)} placeholder={part ? "Pantalla Samsung" : "Forro iPhone 13 Pro"} className={field} /></label>
          <label htmlFor="new-product-category" className={label}>Categoría<select id="new-product-category" value={categoryId} onChange={e => setCategoryId(e.target.value)} className={panelSelect}>
            <option value="">Sin categoría</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
          <label htmlFor="new-product-brand" className={label}>Marca (opcional)<input id="new-product-brand" maxLength={80} value={brand} onChange={e => setBrand(e.target.value)} className={field} /></label>
          <label htmlFor="new-product-description" className={`${label} sm:col-span-2`}>Descripción (opcional)<textarea id="new-product-description" rows={2} maxLength={2000} value={description} onChange={e => setDescription(e.target.value)} className={`${field} py-2`} /></label>
        </div>
        <section aria-labelledby="new-product-photos-title" className="space-y-2">
          <h3 id="new-product-photos-title" className="text-sm font-bold">Fotos (opcional)</h3>
          <label className={`${secondary} cursor-pointer`}><ImagePlus aria-hidden="true" className="size-4" />Elegir fotos
            <input id="new-product-photos" type="file" multiple accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={e => {
              const picked = [...(e.target.files ?? [])]; e.currentTarget.value = "";
              setPhotoError(picked.length + files.length > PHOTOS_MAX ? `Elige hasta ${PHOTOS_MAX} fotos.` : ""); setFiles(current => [...current, ...picked].slice(0, PHOTOS_MAX)); }} /></label>
          {files.length > 0 && <ul className="flex flex-wrap gap-2">{files.map((file, index) => <li key={`${file.name}-${index}`} className="inline-flex min-h-9 items-center gap-1 rounded-full bg-[var(--vy-surface-soft)] pl-3 text-sm">
            <span className="max-w-[12rem] truncate">{file.name}</span>
            <button type="button" aria-label={`Quitar ${file.name}`} onClick={() => setFiles(current => current.filter((_, other) => other !== index))} className={`grid size-9 place-items-center rounded-full ${focus}`}><X aria-hidden="true" className="size-4" /></button></li>)}</ul>}
          <p data-photo-notice className="text-sm text-[var(--vy-text-muted)]">{part ? "Son las fotos para todas las variantes. Cada una puede tener las suyas desde la ficha." : PHOTO_NOTICE}</p>
          {photoError && <p role="alert" className="text-sm text-[#B42318]">{photoError}</p>}
        </section>
      </>}

      <fieldset data-common-values className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-3 sm:p-4"><legend className="px-1 text-sm font-bold">Valores para todas</legend>
        {mode === "add" && product!.variants.length > 0 && <label htmlFor="copy-from" className={label}>Copiar valores de…<select id="copy-from" value={copyFrom} onChange={e => copyValues(e.target.value)} className={panelSelect}>
          {product!.variants.map(variant => <option key={variant.id} value={variant.id}>{variantLabel(variant, product!)} · {variant.sku}</option>)}</select></label>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {!part && <label htmlFor="common-price" className={label}>Precio de venta<AmountInput id="common-price" value={common.price} onChange={value => changeCommon("price", value)} placeholder="35.000" /></label>}
          <label htmlFor="common-cost" className={label}>{showStock ? "Costo (obligatorio con stock inicial)" : "Costo"}<AmountInput id="common-cost" value={common.cost} onChange={value => changeCommon("cost", value)} placeholder="17.000" /></label>
          {showMinimum && <label htmlFor="common-minimum" className={label}>Stock mínimo<input id="common-minimum" inputMode="numeric" maxLength={9} value={common.minimumStock} onChange={e => changeCommon("minimumStock", e.target.value)} className={field} /></label>}
          {showStock && !isList && <label htmlFor="common-initial" className={label}>Stock inicial<input id="common-initial" inputMode="numeric" maxLength={9} value={common.initialStock} onChange={e => changeCommon("initialStock", e.target.value)} className={field} /></label>}
          <label htmlFor="common-warranty" className={label}>Garantía (días)<input id="common-warranty" inputMode="numeric" maxLength={4} value={common.warrantyDays} onChange={e => { setWarrantyTyped(true); setCommonState(current => ({ ...current, warrantyDays: e.target.value })); }} className={field} /></label>
          <label htmlFor="common-condition" className={label}>Condición<select id="common-condition" value={common.condition} onChange={e => changeCondition(e.target.value as Condition)} className={panelSelect}>
            {Object.entries(CONDITIONS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
        </div>
        <div data-for-all><ModelsField id="common-models" label="Todas sirven también para (opcional)" name="Todas sirven también para" models={forAll} failedIds={failedModels} onChange={setForAll} onReplace={replaceEverywhere} />
          <p className="mt-1 text-sm text-[var(--vy-text-muted)]">Se suma a lo que tenga cada fila en «También sirve para». Hasta {MODELS_MAX} modelos por variante, contando estos.</p>
          {forAllProblem && <p role="alert" data-for-all-problem className="mt-1 text-sm font-semibold text-[#B42318]">{forAllProblem}</p>}</div>
        {question && <div role="status" data-common-question className="space-y-2 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-3 text-sm text-[#7A2E0E]">
          <p>Cambiaste el {COMMON_LABELS[question.field]} para todas. {question.differing === 1 ? "1 fila tiene otro valor que escribiste a mano." : `${question.differing} filas tienen otro valor que escribiste a mano.`} ¿Dónde lo aplico?</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" data-apply-all onClick={() => { applyToAll(question.field, question.value); setQuestion(null); }} className={secondary}>A todas las filas</button>
            <button type="button" data-apply-untouched onClick={() => setQuestion(null)} className={secondary}>Solo a las que no toqué</button>
          </div>
        </div>}
        {kind === "UNIT" && <p className="text-sm text-[var(--vy-text-muted)]">Los celulares se crean sin existencias. Después de guardar, usa «Registrar IMEI» para cargar cada equipo.</p>}
        {kind === "SERVICE" && <p className="text-sm text-[var(--vy-text-muted)]">Un servicio no lleva existencias ni stock mínimo.</p>}
      </fieldset>

      <fieldset data-variant-mode className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-3 sm:p-4"><legend className="px-1 text-sm font-bold">Variantes</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {MODE_OPTIONS.map(([value, title, hint]) =>
            <label key={value} data-mode-option={value} className={`flex min-h-14 cursor-pointer items-start gap-2 rounded-2xl border p-3 text-sm ${variantMode === value ? "border-[var(--vy-blue-600)] bg-[#E8EFFE]" : "border-[var(--vy-border)] bg-white"}`}>
              <input type="radio" name="variant-mode" value={value} checked={variantMode === value} onChange={() => { setVariantMode(value); setQuestion(null); }} className="mt-0.5 size-4" />
              <span><span className="block font-semibold">{title}{value === "combine" && <span className="font-normal text-[var(--vy-text-muted)]"> · avanzado</span>}</span><span className="block text-[var(--vy-text-muted)]">{hint}</span></span></label>)}
        </div>
        {isList && <VariantList part={part} rows={listRows} onRowsChange={setListRows} kind={kind} attributeName={attributeName} onAttributeNameChange={setAttributeName} common={common}
          errors={listErrors} failedSkus={failedSkus} forAll={forAll} failedModels={failedModels} onReplaceModel={replaceEverywhere} />}
        {isList && mode === "new" && list.variants.length === 1 && !list.variants[0]!.attributes.length && <p data-list-single className="text-sm text-[var(--vy-text-muted)]">Sin nombres en la lista, {part ? "el repuesto" : "el producto"} se crea con una sola variante (sin atributos), con el código y el stock de la primera fila.</p>}
      </fieldset>

      {!isList && <fieldset data-quick-attributes className="space-y-3 rounded-2xl border border-[var(--vy-border)] p-3 sm:p-4"><legend className="px-1 text-sm font-bold">Variantes rápidas</legend>
        <p className="text-sm text-[var(--vy-text-muted)]">Escribe un atributo y sus valores separados por coma o por línea. Con dos o tres atributos se crean todas las combinaciones (hasta {QUICK_MAX}).</p>
        {attributes.map((attribute, index) => <div key={index} data-attribute={index} className="grid gap-2 sm:grid-cols-[minmax(8rem,12rem)_1fr_auto] sm:items-end">
          <label htmlFor={`attribute-${index}-name`} className={label}>Atributo {index + 1}<input id={`attribute-${index}-name`} maxLength={40} value={attribute.name} placeholder={index === 0 ? "Diseño" : "Color"}
            onChange={e => regenerate(attributes.map((other, at) => at === index ? { ...other, name: e.target.value } : other))} className={field} /></label>
          <label htmlFor={`attribute-${index}-values`} className={label}>Valores<textarea id={`attribute-${index}-values`} rows={2} value={attribute.values} placeholder="Transparente, Mármol negro, Silicona azul"
            onChange={e => regenerate(attributes.map((other, at) => at === index ? { ...other, values: e.target.value } : other))} className={`${field} py-2`} /></label>
          <button type="button" data-remove-attribute={index} aria-label={`Quitar el atributo ${index + 1}`} onClick={() => regenerate(attributes.filter((_, at) => at !== index))} className={`${ghost} justify-center text-[#B42318]`}><Trash2 aria-hidden="true" className="size-4" /></button>
        </div>)}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {attributes.length < ATTRIBUTES_MAX && <button type="button" data-add-attribute onClick={() => regenerate([...attributes, { name: "", values: "" }])} className={ghost}><Plus aria-hidden="true" className="size-4" />Agregar atributo</button>}
          {removed.length > 0 && <button type="button" data-restore-rows onClick={() => { setRemoved([]); regenerate(attributes, []); }} className={ghost}>Volver a mostrar {removed.length === 1 ? "la fila quitada" : `las ${removed.length} filas quitadas`}</button>}
        </div>
        {tooMany && <p role="alert" data-too-many className="text-sm font-semibold text-[#B42318]">Son {generated.total} combinaciones: el máximo es {QUICK_MAX}. Quita valores.</p>}
        {repeated && <div role="alert" data-repeated-attribute className="space-y-2 rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-3 text-sm text-[#7A2E0E]">
          <p className="font-semibold">{repeatedAttributeText(repeated)}</p>
          <p>Con dos atributos «{repeated}» cada valor se mezcla con los del otro («{valuesOfAttribute(attributes, repeated).slice(0, 2).join(" · ")}»). No se combina nada hasta que elijas.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" data-use-list onClick={() => switchToList(repeated)} className={secondary}>Usar la lista ({valuesOfAttribute(attributes, repeated).length} variantes)</button>
            <button type="button" data-combine-anyway onClick={() => regenerate(renameRepeated(attributes))} className={secondary}>Son atributos distintos: combinar</button>
          </div>
        </div>}
      </fieldset>}

      {!isList && !tooMany && rows.length > 0 && <section aria-labelledby="quick-rows-title" data-quick-rows className="space-y-2">
        <h3 id="quick-rows-title" className="text-sm font-bold">{rows.length === 1 ? "1 variante" : `${rows.length} variantes`}</h3>
        <div aria-hidden="true" className={`hidden text-xs font-semibold uppercase tracking-wide text-[var(--vy-text-muted)] lg:grid ${rowGrid}`}>
          <span>Variante</span>{!part && <span>Precio</span>}<span>Costo</span>{showMinimum && <span>Mínimo</span>}{showStock && <span>Stock inicial</span>}<span>SKU</span><span>Código de barras</span><span />
        </div>
        <ul className="space-y-2">{rows.map((row, index) => {
          const title = row.attributes.map(pair => pair.value).join(" · ") || referenceName || "Variante";
          const problems = rowErrors[row.key] ?? [];
          const skuReason = failedSkus.skus.has(row.sku.trim().toUpperCase()) ? failedSkus.reason : row.skuState?.reason ?? null;
          const skuProblem = skuReason === "TAKEN" ? "Ya existe en tu inventario." : skuReason === "REPEATED" ? "Repetido en la lista." : null;
          const edit = (fieldName: "price" | "cost" | "minimumStock" | "initialStock" | "sku" | "barcode", value: string) => setRows(current => editRow(current, row.key, fieldName, value));
          const cell = (fieldName: "price" | "cost" | "minimumStock" | "initialStock", text: string, money: boolean) =>
            <label htmlFor={`row-${index}-${fieldName}`} className="grid min-w-0 gap-1 text-xs font-medium"><span className="lg:sr-only">{text}</span>
              <input id={`row-${index}-${fieldName}`} inputMode="numeric" maxLength={money ? 17 : 9} value={row[fieldName]} onChange={e => edit(fieldName, money ? formatAmountInput(e.target.value, e.target.value.length, row[fieldName], (e.nativeEvent as InputEvent).inputType).value : e.target.value)}
                aria-label={`${text} de ${title}`} className={`${small} ${row.touched.includes(fieldName) ? "border-[var(--vy-blue-600)] bg-[#F5F8FF]" : ""}`} /></label>;
          return <li key={row.key} data-variant-draft={index} className={`rounded-2xl border p-3 lg:rounded-xl lg:p-2 ${problems.length || skuProblem ? "border-[#F4C7C2] bg-[#FFFBFA]" : "border-[var(--vy-border)]"}`}>
            <div className={`${rowGrid} grid-cols-2`}>
              <p className="col-span-2 min-w-0 self-center break-words font-semibold lg:col-span-1">{title}</p>
              {!part && cell("price", "Precio", true)}{cell("cost", "Costo", true)}
              {showMinimum && cell("minimumStock", "Mínimo", false)}{showStock && cell("initialStock", "Stock inicial", false)}
              <label htmlFor={`row-${index}-sku`} className="col-span-2 grid min-w-0 gap-1 text-xs font-medium lg:col-span-1"><span className="lg:sr-only">SKU</span>
                <input id={`row-${index}-sku`} maxLength={80} value={row.sku} onChange={e => edit("sku", e.target.value)} aria-label={`SKU de ${title}`} aria-invalid={Boolean(skuProblem) || undefined}
                  className={`${small} uppercase ${skuProblem ? "border-[#B42318]" : ""}`} />
                {skuProblem && <span data-sku-problem className="text-xs font-semibold text-[#B42318]">{skuProblem}</span>}</label>
              <label htmlFor={`row-${index}-barcode`} className="grid min-w-0 gap-1 text-xs font-medium"><span className="lg:sr-only">Código de barras</span>
                <input id={`row-${index}-barcode`} maxLength={64} value={row.barcode} onChange={e => edit("barcode", e.target.value)} aria-label={`Código de barras de ${title}`} placeholder="Opcional" className={small} /></label>
              <button type="button" data-remove-row={index} aria-label={`Quitar la fila ${title}`} disabled={rows.length === 1}
                onClick={() => { const next = [...removed, row.key]; setRemoved(next); setRows(current => current.filter(other => other.key !== row.key)); }}
                className={`grid size-11 place-items-center self-end justify-self-end rounded-xl text-[#B42318] hover:bg-[#FEF3F2] disabled:text-[var(--vy-text-subtle)] ${focus}`}><Trash2 aria-hidden="true" className="size-5" /></button>
            </div>
            {problems.length > 0 && <ul role="alert" className="mt-1 text-xs font-semibold text-[#B42318]">{problems.map(problem => <li key={problem}>{problem}</li>)}</ul>}
          </li>;
        })}</ul>
      </section>}

      <div data-quick-summary role="status" className="rounded-2xl bg-[var(--vy-surface-soft)] p-4 text-sm">
        <p className="font-semibold">{summaryText(summary, kind)}</p>
        {showStock && summary.stock > 0 && <p className="text-[var(--vy-text-muted)]">Valor a costo: <strong className="text-[var(--vy-text)]">{formatPesos(summary.valueAtCost)}</strong>. Cada fila entra como «Alta inicial» con su costo.</p>}
        {modelCounts.added > 0 && <div data-models-summary className="mt-1">
          <p>También sirve para: <strong>{modelsSummaryText(modelCounts)}</strong></p>
          {modelCounts.created.length > 0 && <p data-new-models className="max-h-32 overflow-y-auto text-[#05603A]">{newModelsText(modelCounts.created)}</p>}
          {unchecked && <p className="text-[#93370D]">No pudimos comprobar cuáles ya existen. Al guardar no se duplica ninguno.</p>}
        </div>}
      </div>
      {errors.length > 0 && <ul role="alert" className="space-y-1 text-sm text-[#B42318]">{errors.map(error => <li key={error}>{error}</li>)}</ul>}
      {command.failureView}
      {command.busy && <p role="status" className="text-sm font-semibold text-[var(--vy-blue-700)]">{command.busy}</p>}
      <button type="submit" data-submit-product disabled={Boolean(command.busy) || tooMany || Boolean(repeated) || !count || count > QUICK_MAX} className={`${primary} w-full`}><Plus aria-hidden="true" className="size-5" />
        {mode === "new" ? `Crear ${part ? "repuesto" : "producto"}${count > 1 ? ` con ${count} variantes` : ""}` : `Agregar ${count === 1 ? "1 variante" : `${count} variantes`}`}</button>
    </form>
  </Sheet>;
}
