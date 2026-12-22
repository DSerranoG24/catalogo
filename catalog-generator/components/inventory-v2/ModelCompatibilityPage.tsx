"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, CheckCircle2, ChevronDown, Link2 } from "lucide-react";
import { apiRequest, useStoredSession } from "@/lib/api";
import { inventoryFailure } from "@/lib/inventory-v2-ui.mjs";
import { modelLabel } from "@/lib/item-compatibilities-ui.mjs";
import { applyResolved, foldName, localProposal, MODELS_MAX, modelsProblem, newModelsText, parseResolvedModels, pickedModel, replaceModel, textsToCheck, type FormModel, type ModelInput, type ResolvedModels } from "@/lib/quick-models-ui.mjs";
import { applySummary, batchBody, candidatesPath, categoriesOf, doubtful, filterRows, finished, groupByProduct, keepPlan, makeOwnModelPlan, makePlan, makeRemovalPlan, mergeCandidates, overLimitText, OWN_MODEL_PATH, ownCheckBody, ownModelsLine, parseBatch, parseCandidates, parseOwnCheck, parseOwnModels, parseRemoval, planDone, planResult, planSize, readPlan, REASONS,
  removalBody, removalLine, removedLine, removes, resultLine, rowState, summaryLine, withBatch, type Candidate, type OwnModelList, type OwnModels, type Plan, type ProductGroup } from "@/lib/model-compatibility-ui.mjs";
import { AddModelField } from "./compatibility";
import { ModelsField } from "./quick-models";
import { Notice, Pill, focus, ghost, label, primary, secondary, useInventoryCommand } from "./shared";

const select = `min-h-11 w-full min-w-0 rounded-xl border border-[var(--vy-field-border)] bg-white px-3 text-[var(--vy-text)] ${focus}`;
const variantsText = (count: number) => count === 1 ? "1 variante" : `${count} variantes`;
const productsText = (count: number) => count === 1 ? "1 producto" : `${count} productos`;

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return <section aria-labelledby={`step-${number}`} data-step={number} className="space-y-4 rounded-3xl bg-white p-4 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-6">
    <h2 id={`step-${number}`} className="flex items-center gap-3 text-lg font-bold text-[var(--vy-text)]"><span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-[#E8EFFE] text-sm text-[var(--vy-blue-700)]">{number}</span>{title}</h2>
    {children}
  </section>;
}

/** A checkbox that also says «some of them». */
function GroupCheckbox({ checked, some, name, onChange }: { checked: boolean; some: boolean; name: string; onChange: (checked: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = some && !checked; }, [some, checked]);
  return <input ref={ref} type="checkbox" aria-label={`Todas las variantes de ${name}`} checked={checked} onChange={event => onChange(event.target.checked)} className="size-5 shrink-0" />;
}

/** `taking` (I-10d): the model that is going to be taken out; every variant has it, so the reason is not said. */
function Group({ group, off, models, own = null, taking = null, onToggle }: { group: ProductGroup; off: Set<string>; models: FormModel[]; own?: OwnModels | null; taking?: string | null; onToggle: (ids: string[], on: boolean) => void }) {
  const [open, setOpen] = useState(true);
  const on = group.rows.filter(row => !off.has(row.id)).length;
  return <li data-candidate-product={group.name} className="rounded-2xl border border-[var(--vy-border)]">
    <div className="flex flex-wrap items-center gap-x-3 rounded-t-2xl bg-[var(--vy-surface-soft)] px-3 py-2">
      <label className="grid min-h-11 place-items-center px-1"><GroupCheckbox name={group.name} checked={on === group.rows.length} some={on > 0} onChange={value => onToggle(group.rows.map(row => row.id), value)} /></label>
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)} className={`flex min-h-11 min-w-48 flex-1 items-center justify-between gap-2 rounded-xl text-left ${focus}`}>
        <span className="min-w-0"><span className="block font-bold wrap-anywhere">{group.name}{group.archived && <> <Pill tone="muted">Archivado</Pill></>}</span><span className="block text-xs text-[var(--vy-text-muted)]">{group.category?.name ?? "Sin categoría"} · {on} de {group.rows.length} marcadas</span></span>
        <ChevronDown aria-hidden="true" className={`size-5 shrink-0 text-[var(--vy-text-muted)] ${open ? "rotate-180" : ""}`} /></button>
      {taking && <button type="button" data-tick-product={group.name} onClick={() => onToggle(group.rows.map(row => row.id), on < group.rows.length)} className={`${ghost} ml-12 shrink-0 text-sm sm:ml-0`}>{on < group.rows.length ? "Marcar producto" : "Desmarcar producto"}</button>}
    </div>
    {open && <ul className="divide-y divide-[var(--vy-border)]">{group.rows.map(row => {
      const state = models.length ? rowState(row, models, own) : null, checked = !off.has(row.id);
      return <li key={row.id}><label data-candidate={row.label} className="flex min-h-12 cursor-pointer items-start gap-3 px-4 py-3">
        <input type="checkbox" checked={checked} onChange={event => onToggle([row.id], event.target.checked)} className="mt-0.5 size-5 shrink-0" />
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="font-semibold wrap-anywhere">{row.label}</span>{taking ? row.models.some(model => model.modelId === taking && model.pending) && <Pill tone="muted">sin confirmar</Pill> : row.reasons.map(reason => <Pill key={reason} tone={reason === "COMPATIBLE" ? "ok" : "muted"}>{REASONS[reason]}</Pill>)}</span>
          <span className="block text-xs text-[var(--vy-text-muted)] wrap-anywhere">{row.sku}{row.models.length ? ` · Sirve para ${row.models.map(modelLabel).join(", ")}` : ""}</span>
          {state?.overLimit ? <span data-over-limit className="block text-sm font-semibold text-[#B42318]">Queda fuera: tendría {state.total} modelos. Máximo {MODELS_MAX} modelos por variante.</span>
            : state && state.has.length > 0 && <span data-has className="block text-sm font-semibold text-[#067647]">{models.length === 1 ? "Ya lo tiene" : `Ya tiene ${state.has.map(model => model.label).join(", ")}`}</span>}
          {state && state.own.length > 0 && <span data-own-model className="block text-sm font-semibold text-[var(--vy-text-muted)]">Ya es de {state.own.map(model => model.label).join(", ")}: no se le agrega.</span>}
        </span>
      </label></li>; })}</ul>}
  </li>;
}

/**
 * Inventario I-10c (docs/inventory-v2-contract.md, 9.17): choose a model, review every variant of it in all the products, choose the models to
 * add and confirm. It is applied once, to what there is now: in batches of 100 (the bulk action of I-10), each with its own key, so it
 * can be resumed, also after reloading, without duplicates. I-10d (9.18): «Quitar un modelo», the same way: the variants that have it.
 */
export default function ModelCompatibilityPage() {
  const account = useStoredSession()?.user.id ?? null;
  const [taking, setTaking] = useState(false);
  const [origin, setOrigin] = useState<{ model: ModelInput; label: string; nonce: number } | null>(null);
  const [list, setList] = useState<{ nonce: number; rows: Candidate[]; total: number; ready: boolean; label: string; modelId: string | null; error: ReturnType<typeof inventoryFailure> | null } | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set()), [models, setModels] = useState<FormModel[]>([]);
  const [productId, setProductId] = useState(""), [categoryId, setCategoryId] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null), [running, setRunning] = useState(false), [unchecked, setUnchecked] = useState(false);
  const asked = useRef(new Set<string>());
  // I-12: the variants already of each model to add (by their name), and the compatibilities with their own model there today.
  const [own, setOwn] = useState<{ key: string; map: OwnModels | null } | null>(null);
  const [ownList, setOwnList] = useState<OwnModelList | null>(null), [ownNonce, setOwnNonce] = useState(0);
  const busy = useRef(false), done = useRef<HTMLHeadingElement>(null);
  const command = useInventoryCommand(undefined, () => { if (plan) void run(plan); });

  // What was left halfway in this tab, by this account.
  useEffect(() => { if (account) { const kept = readPlan(window.sessionStorage, account); if (kept) queueMicrotask(() => setPlan(current => current ?? kept)); } }, [account]);

  // Every page of the candidates: the owner reviews the whole list, so nothing is applied before it is complete.
  useEffect(() => {
    if (!origin) return;
    let active = true;
    const { nonce } = origin;
    void (async () => {
      let rows: Candidate[] = [];
      try {
        for (let page = 1; ; page++) {
          const answer = parseCandidates(await apiRequest<unknown>(candidatesPath(origin.model, page, taking)));
          if (!active) return;
          rows = mergeCandidates(rows, answer.variants);
          // «5G» starts unticked, once, and so does every variant when taking a model out (I-10d): reviewing the list again keeps what the owner ticked.
          const fresh = rows.filter(row => (taking || doubtful(row)) && !asked.current.has(row.id)).map(row => row.id);
          if (fresh.length) { for (const id of fresh) asked.current.add(id); setOff(value => new Set([...value, ...fresh])); }
          setList({ nonce, rows, total: answer.total, ready: !answer.hasMore, label: modelLabel(answer.model), modelId: answer.model.modelId, error: null });
          if (!answer.hasMore) return;
        }
      } catch (cause) { if (active) setList({ nonce, rows: [], total: 0, ready: false, label: origin.label, modelId: null, error: inventoryFailure(cause) }); }
    })();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- changing «Agregar / Quitar» starts over (origin is cleared).
  }, [origin]);

  // A model written with another brand or pasted is looked up among the account's (as in the quick creation, I-10b).
  const toCheck = textsToCheck([models]), checkKey = JSON.stringify(toCheck);
  useEffect(() => {
    if (!toCheck.length) return;
    let active = true;
    apiRequest<unknown>("/inventory/device-models/resolve", { method: "POST", body: JSON.stringify({ names: toCheck }) }).then(value => parseResolvedModels(value, toCheck)).then(
      answers => { if (active) { setUnchecked(false); setModels(current => applyResolved(current, answers)); } },
      () => { if (active) { setUnchecked(true); setModels(current => applyResolved(current, new Map(toCheck.map(text => [foldName(text), { model: null, proposal: localProposal(text) }])) as ResolvedModels)); } });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checkKey is what is asked.
  }, [checkKey]);

  const current = list && origin && list.nonce === origin.nonce ? list : null;
  const rows = useMemo(() => current?.rows ?? [], [current]);
  const products = useMemo(() => groupByProduct(rows), [rows]), categories = useMemo(() => categoriesOf(rows), [rows]);
  const shown = useMemo(() => filterRows(rows, productId, categoryId), [rows, productId, categoryId]), filtered = Boolean(productId || categoryId);
  const chosen = useMemo(() => rows.filter(row => !off.has(row.id)), [rows, off]), shownChosen = shown.filter(row => !off.has(row.id)).length;
  const problem = modelsProblem(models), resolving = models.some(model => model.state === "checking");
  const ownKey = !taking && current?.ready && rows.length && models.length && !resolving && !problem ? JSON.stringify([current.nonce, models.map(model => model.key)]) : "";
  const ownMap = own && own.key === ownKey ? own.map : null, checking = resolving || Boolean(ownKey && own?.key !== ownKey);
  const summary = useMemo(() => applySummary(chosen, models, ownMap), [chosen, models, ownMap]);
  const total = summary.models.reduce((sum, entry) => sum + entry.rows.length, 0), created = models.filter(model => model.state === "new").map(model => model.label);

  useEffect(() => {
    if (!ownKey || !current) return;
    let active = true;
    const asking = models;
    apiRequest<unknown>("/inventory/compatibilities/own-model-check", { method: "POST", body: JSON.stringify(ownCheckBody(current.rows, asking)) }).then(value => parseOwnCheck(value, asking)).then(
      map => { if (active) setOwn({ key: ownKey, map }); },
      // Without the check the batches still leave them out (the API decides); only the summary cannot say it before.
      () => { if (active) setOwn({ key: ownKey, map: null }); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ownKey says what is asked.
  }, [ownKey]);
  useEffect(() => {
    if (!account) return;
    let active = true;
    apiRequest<unknown>(OWN_MODEL_PATH).then(parseOwnModels).then(value => { if (active) setOwnList(value); }, () => { if (active) setOwnList(null); });
    return () => { active = false; };
  }, [account, ownNonce]);

  function start(model: ModelInput, text: string) { asked.current = new Set(); setOrigin({ model, label: text, nonce: Date.now() }); setOff(new Set()); setProductId(""); setCategoryId(""); }
  function reset() { setOrigin(null); setList(null); setModels([]); setOff(new Set()); setPlan(null); setOwnNonce(value => value + 1); command.clearFailure(); if (account) keepPlan(window.sessionStorage, null); }
  function choose(value: boolean) { if (value === taking) return; reset(); setTaking(value); }
  /** The list again, with what was unticked still unticked. */
  function review(keepModels: boolean) {
    setPlan(null); command.clearFailure(); keepPlan(window.sessionStorage, null);
    if (!keepModels) setModels([]);
    setOrigin(value => value && { ...value, nonce: Date.now() });
  }
  function toggle(ids: string[], on: boolean) { setOff(value => { const next = new Set(value); for (const id of ids) { if (on) next.delete(id); else next.add(id); } return next; }); }

  async function run(from: Plan) {
    if (busy.current) return;
    busy.current = true; setRunning(true);
    let at = from; setPlan(at); keepPlan(window.sessionStorage, at);
    try {
      while (!finished(at)) {
        const batch = at.batches[at.done.length]!;
        const out = removes(at), sent = await command.send(out ? { action: "modelCompatibilityRemoval", resourceId: batch.key, path: "/inventory/compatibilities/remove", label: "Quitando…", body: removalBody(batch) }
          : { action: "modelCompatibility", resourceId: batch.key, path: "/inventory/compatibilities", label: "Agregando…", body: batchBody(batch) }, reply => { at = withBatch(at, out ? parseRemoval(reply) : parseBatch(reply)); setPlan(at); keepPlan(window.sessionStorage, at); });
        if (!sent) return;
      }
      requestAnimationFrame(() => done.current?.focus());
    } finally { busy.current = false; setRunning(false); }
  }
  function confirm() {
    if (!account || !total || problem || checking || !current?.ready) return;
    void run(makePlan({ base: crypto.randomUUID(), account, source: current.label, summary }));
  }

  function removeOwn() {
    if (!account || !ownList?.total || plan) return;
    void run(makeOwnModelPlan({ base: crypto.randomUUID(), account, models: ownList.models }));
  }

  function confirmRemoval() {
    if (!account || !chosen.length || !current?.ready || !current.modelId) return;
    void run(makeRemovalPlan({ base: crypto.randomUUID(), account, source: current.label, modelId: current.modelId, rows: chosen }));
  }

  const out = plan ? removes(plan) : false;
  const result = plan ? planResult(plan) : null, complete = Boolean(plan && finished(plan));
  return <main className="vy-theme mx-auto w-full max-w-5xl space-y-5 px-4 pb-28 pt-5 sm:px-8 lg:pb-8 lg:pt-4" data-model-compatibility>
    <Link href="/dashboard/inventario" className={ghost}><ArrowLeft aria-hidden="true" className="size-5" />Inventario</Link>
    <div className="flex min-w-0 items-center gap-4">
      <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(135deg,#EEF4FF,#D6E2FF)] text-[var(--vy-blue-600)] shadow-[0_12px_24px_-16px_rgba(4,80,229,0.7)]"><Link2 className="size-7" /></span>
      <div className="min-w-0"><h1 className="text-2xl font-bold tracking-tight text-[var(--vy-text)] sm:text-4xl">Compatibilidades por modelo</h1><p className="text-base text-[var(--vy-text-muted)]">Agrega un modelo a todas las variantes de otro, o quítalo, en todos tus productos a la vez.</p></div>
    </div>

    {plan && result ? <section aria-labelledby="plan-title" data-action={out ? "remove" : "add"} data-plan={complete ? "done" : running ? "running" : "stopped"} className="space-y-4 rounded-3xl bg-white p-4 shadow-[0_24px_60px_-40px_rgba(1,28,79,0.55)] sm:p-6">
      <h2 id="plan-title" ref={done} tabIndex={-1} className="flex items-center gap-2 text-xl font-bold outline-none">{complete && <CheckCircle2 aria-hidden="true" className="size-6 shrink-0 text-[#067647]" />}{complete ? "Listo" : running ? (out ? "Quitando…" : "Agregando…") : "Quedó a medias"}</h2>
      {!complete && <div className="space-y-2">
        <p role="status" data-progress className="font-semibold">{planDone(plan)} de {planSize(plan)} listas{plan.batches.length > 1 ? ` · lote ${Math.min(plan.done.length + 1, plan.batches.length)} de ${plan.batches.length}` : ""}</p>
        <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-[#E6EEFF]"><div className="h-full rounded-full bg-[var(--vy-blue-600)]" style={{ width: `${Math.round(planDone(plan) / planSize(plan) * 100)}%` }} /></div>
        {running ? <p className="text-sm text-[var(--vy-text-muted)]">No cierres esta página. Si se corta, podrás continuar desde aquí.</p>
          : <p className="text-sm text-[var(--vy-text-muted)]">{out ? `Quitar ${plan.source}. Lo que ya se quitó queda guardado.` : `Variantes de ${plan.source}. Lo que ya se agregó queda guardado.`} Al continuar no se repite nada.</p>}
      </div>}
      {!running && command.failure?.code !== "VARIANT_NOT_FOUND" && command.failureView}
      {!running && command.failure?.code === "VARIANT_NOT_FOUND" && <Notice title="Una de las variantes ya no está" detail="El inventario cambió mientras tanto. Ese lote no se aplicó. Revisa la lista de nuevo y confirma las que faltan: lo que ya se hizo no se repite." />}
      {(complete || plan.done.length > 0) && <ul data-result className="space-y-1">{result.models.filter(entry => complete || entry.added || entry.already).map(entry => <li key={entry.label} className="font-semibold">{out ? removedLine(entry) : resultLine(entry)}</li>)}</ul>}
      {complete && result.products.length > 0 && <div><h3 className="text-sm font-bold uppercase tracking-wide text-[var(--vy-text-muted)]">Por producto</h3>
        <ul data-result-products className="mt-2 divide-y divide-[var(--vy-border)] rounded-2xl border border-[var(--vy-border)]">{result.products.map(product => <li key={product.id} className="flex items-center justify-between gap-3 px-4 py-2"><Link href={`/dashboard/inventario?producto=${product.id}`} className={`inline-flex min-h-11 min-w-0 items-center font-semibold text-[var(--vy-blue-700)] underline wrap-anywhere ${focus}`}>{product.name}</Link><span className="shrink-0 text-sm text-[var(--vy-text-muted)]">{variantsText(product.variants)}</span></li>)}</ul></div>}
      {complete && result.left.length > 0 && <div data-result-left className="rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-4 text-sm text-[#7A2E0E]"><p className="font-semibold">{overLimitText(result.left.length, true)}</p>
        <ul className="mt-1 list-disc pl-5">{result.left.slice(0, 20).map(row => <li key={row.id}>{row.productName} · {row.label}</li>)}</ul>{result.left.length > 20 && <p>Y {result.left.length - 20} más.</p>}</div>}
      {!running && <div className="flex flex-wrap gap-3">
        {complete ? <><button type="button" data-again onClick={reset} className={primary}>Elegir otro modelo</button>{origin && !out && <button type="button" onClick={() => review(false)} className={`${secondary} min-h-12`}>Agregar otro a la misma lista</button>}</>
          : <>{command.failure?.code !== "VARIANT_NOT_FOUND" && command.failure?.action !== "retry" && <button type="button" data-resume onClick={() => void run(plan)} className={primary}>Continuar</button>}
            {origin ? <button type="button" data-review onClick={() => review(true)} className={`${secondary} min-h-12`}>Revisar la lista de nuevo</button> : <button type="button" data-discard onClick={reset} className={`${secondary} min-h-12`}>Dejarlo así</button>}</>}
      </div>}
    </section> : <>
      {!origin && ownList && ownList.total > 0 && <section aria-labelledby="own-title" data-own-models className="space-y-3 rounded-3xl border border-[#F9DBAF] bg-[#FFF6ED] p-4 text-[#7A2E0E] sm:p-6">
        <h2 id="own-title" className="text-lg font-bold">{ownModelsLine(ownList.total)}</h2>
        <p className="text-sm">Por ejemplo, un forro «IP 14 Pro» que dice que también sirve para el IP 14 Pro. No hace falta: ya es de ese modelo. Al quitarlas no cambian los nombres, los precios ni las existencias.</p>
        <ul data-own-list className="space-y-1 text-sm">{ownList.models.slice(0, 8).map(entry => <li key={entry.modelId}><span className="font-semibold">{entry.label}</span>: {entry.rows.slice(0, 3).map(row => row.label).join(", ")}{entry.rows.length > 3 ? ` y ${entry.rows.length - 3} más` : ""}</li>)}</ul>
        {ownList.models.length > 8 && <p className="text-sm">Y {ownList.models.length - 8} modelos más.</p>}
        <button type="button" data-remove-own disabled={!account} onClick={removeOwn} className={`${primary} w-full !bg-[#B42318] !shadow-none hover:!bg-[#912018] sm:w-auto`}>{ownList.total === 1 ? "Quitarla" : `Quitar las ${ownList.total}`}</button>
      </section>}
      <div role="group" aria-label="Qué quieres hacer" className="grid grid-cols-2 gap-1 rounded-2xl bg-[var(--vy-surface-soft)] p-1 sm:inline-grid">
        {[false, true].map(value => <button key={String(value)} type="button" data-mode={value ? "remove" : "add"} aria-pressed={taking === value} onClick={() => choose(value)}
          className={`min-h-11 rounded-xl px-4 font-semibold ${taking === value ? "bg-white text-[var(--vy-blue-700)] shadow-sm" : "text-[var(--vy-text-muted)] hover:text-[var(--vy-text)]"} ${focus}`}>{value ? "Quitar un modelo" : "Agregar un modelo"}</button>)}
      </div>
      <Step number={1} title={taking ? "¿Qué modelo quieres quitar?" : "¿Qué modelo tienes?"}>
        {origin ? <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--vy-surface-soft)] p-3"><span className="text-sm">{taking ? "Quitar" : "Variantes de"}</span><span data-origin className="rounded-full bg-[#F4F3FF] px-3 py-1 text-sm font-semibold text-[#5925DC]">{current?.label ?? origin.label}</span>
          <button type="button" onClick={reset} className={`${ghost} ml-auto text-sm`}>Cambiar</button></div>
          : <><AddModelField id="origin-model" label="Modelo" lookup onPick={picked => start(picked.model, picked.label)} /><p className="text-sm text-[var(--vy-text-muted)]">{taking ? "Por ejemplo, «Samsung A37». Verás todas las variantes que lo tienen en «También sirve para»." : "Por ejemplo, «Samsung A36». Buscamos sus variantes en todos tus productos."}</p></>}
        {origin && !current && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Buscando variantes…</p>}
        {current?.error && <Notice title={current.error.title} detail={current.error.detail}><button type="button" onClick={() => review(true)} className={secondary}>Reintentar</button></Notice>}
        {current?.ready && !rows.length && <p data-no-candidates className="rounded-2xl border border-dashed border-[var(--vy-border)] px-4 py-6 text-center text-sm text-[var(--vy-text-muted)]">{taking ? `Ninguna variante tiene ${current.label} en «También sirve para».` : `No encontramos variantes de ${current.label}. Buscamos el modelo en el nombre de la variante y del producto, y en «También sirve para».`}</p>}
      </Step>

      {current && rows.length > 0 && <Step number={2} title="Revisa las variantes">
        <p className="text-sm text-[var(--vy-text-muted)]">Son {variantsText(current.total)} de {productsText(products.length)}. {taking ? "Vienen desmarcadas: marca las que ya no deben tenerlo." : "Desmarca las que no sirvan: según el diseño o el material, puede que un forro no le quede al otro modelo."}</p>
        {!taking && rows.some(doubtful) && <p data-doubtful className="text-sm font-semibold text-[var(--vy-text)]">Las que dicen «{REASONS.NAME_5G}» vienen desmarcadas: márcalas si son del mismo teléfono.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>Producto<select data-filter-product value={productId} onChange={event => setProductId(event.target.value)} className={select}><option value="">Todos</option>{products.map(group => <option key={group.id} value={group.id}>{group.name} ({group.rows.length})</option>)}</select></label>
          <label className={label}>Categoría<select data-filter-category value={categoryId} onChange={event => setCategoryId(event.target.value)} className={select}><option value="">Todas</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" data-chosen className="mr-auto font-semibold">{chosen.length} de {rows.length} marcadas{filtered && chosen.length > shownChosen ? ` (${chosen.length - shownChosen} fuera del filtro)` : ""}</p>
          <button type="button" data-untick-all disabled={!shownChosen} onClick={() => toggle(shown.map(row => row.id), false)} className={secondary}>{filtered ? "Desmarcar las del filtro" : "Desmarcar todo"}</button>
          <button type="button" data-tick-all disabled={shownChosen === shown.length} onClick={() => toggle(shown.map(row => row.id), true)} className={secondary}>{filtered ? "Marcar las del filtro" : "Marcar todo"}</button>
        </div>
        {!current.ready && <p role="status" className="text-sm text-[var(--vy-text-muted)]">Cargando… {rows.length} de {current.total}</p>}
        {shown.length ? <ul aria-label="Variantes por producto" className="space-y-3">{groupByProduct(shown).map(group => <Group key={group.id} group={group} off={off} models={taking || problem || checking ? [] : models} own={ownMap} taking={taking ? current.modelId : null} onToggle={toggle} />)}</ul> : <p className="text-sm text-[var(--vy-text-muted)]">Ninguna variante con ese filtro.</p>}
      </Step>}

      {taking && current?.ready && rows.length > 0 && <Step number={3} title="Confirma">
        <p data-summary aria-live="polite" className="font-semibold">{removalLine(current.label, chosen)}</p>
        <p className="text-sm text-[var(--vy-text-muted)]">Solo se quita de «También sirve para»: no cambian los nombres, los precios ni las existencias. También dejará de verse en tu tienda. Si te equivocas, puedes volver a agregarlo.</p>
        <button type="button" data-apply disabled={!chosen.length || !account} onClick={confirmRemoval} className={`${primary} w-full !bg-[#B42318] !shadow-none hover:!bg-[#912018] disabled:!bg-[#A9B5CC] sm:w-auto`}>{chosen.length ? `Quitar de ${variantsText(chosen.length)}` : "Nada por quitar"}</button>
      </Step>}

      {!taking && current?.ready && rows.length > 0 && <Step number={3} title="¿Para qué otros modelos sirven?">
        <ModelsField id="target-models" label="Agregar modelo" name="Modelos que se van a agregar" models={models} alsoForAll={current.modelId ? [pickedModel({ model: { modelId: current.modelId }, label: current.label })] : []} failedIds={new Set()}
          onChange={setModels} onReplace={(key, model) => setModels(value => replaceModel(value, key, model))} />
        {problem && <p role="alert" className="text-sm font-semibold text-[#B42318]">{problem}</p>}
        {unchecked && created.length > 0 && <p className="text-sm text-[var(--vy-text-muted)]">No pudimos comprobar si ya los tienes. Al guardar no se duplica ninguno.</p>}
      </Step>}

      {!taking && current?.ready && rows.length > 0 && models.length > 0 && !problem && <Step number={4} title="Confirma">
        <div data-summary aria-live="polite" className="space-y-2">
          {checking ? <p className="text-sm text-[var(--vy-text-muted)]">Comprobando los modelos…</p> : !chosen.length ? <p>No hay variantes marcadas.</p> : summary.models.map(entry => <p key={entry.model.key} className="font-semibold">{summaryLine(entry)}</p>)}
          {!checking && created.length > 0 && <p className="text-sm">{newModelsText(created)}</p>}
          {!checking && summary.overLimit.length > 0 && <p data-summary-left className="rounded-2xl border border-[#F9DBAF] bg-[#FFF6ED] p-3 text-sm font-semibold text-[#7A2E0E]">{overLimitText(summary.overLimit.length)}</p>}
        </div>
        <p className="text-sm text-[var(--vy-text-muted)]">Se aplica una vez, a lo que tienes ahora. Las variantes que crees después no lo heredan. También se verá en tu tienda.</p>
        <button type="button" data-apply disabled={!total || checking || !account} onClick={confirm} className={`${primary} w-full sm:w-auto`}>{total ? `Agregar a ${variantsText(new Set(summary.models.flatMap(entry => entry.rows.map(row => row.id))).size)}` : "Nada por agregar"}</button>
      </Step>}
    </>}
  </main>;
}
