"use client";

import { useState, type ClipboardEvent } from "react";
import { Loader2, Pencil, X } from "lucide-react";
import { addModels, isModelList, namedModel, pastedModels, pickedModel, type FormModel } from "@/lib/quick-models-ui.mjs";
import { AddModelField, NewModelEditor } from "./compatibility";
import { focus } from "./shared";

const TONES: Record<FormModel["state"], string> = { known: "bg-[#F4F3FF] text-[#5925DC]", new: "bg-[#ECFDF3] text-[#05603A]", noBrand: "border border-dashed border-[#B54708] bg-[#FFFAEB] text-[#93370D]", checking: "bg-[var(--vy-surface-soft)] text-[var(--vy-text-muted)]" };

/**
 * I-10b (docs/inventory-v2-contract.md, 9.16): «También sirve para» while creating: the chips and «Agregar modelo» of the ficha, kept in the
 * form until it is saved. A new model says so, and its brand (the first word) can be changed from its chip: the change goes to every
 * row with that model (`onReplace`). Pasting «A37, A57» adds one chip per model.
 */
export function ModelsField({ id, label, name, models, alsoForAll = [], compact = false, failedIds, onChange, onReplace, onEmptyEnter }: {
  id: string; label: string; name: string; models: FormModel[]; alsoForAll?: FormModel[]; compact?: boolean; failedIds: Set<string>;
  onChange: (update: (models: FormModel[]) => FormModel[]) => void; onReplace: (key: string, model: FormModel) => void; onEmptyEnter?: () => void;
}) {
  const [editing, setEditing] = useState<{ key: string; brand: string; model: string } | null>(null);
  function edit(model: FormModel) { setEditing({ key: model.key, brand: model.named?.brandName ?? "", model: model.named?.modelName ?? model.text }); }
  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text/plain");
    if (!isModelList(text)) return false;
    event.preventDefault();
    onChange(current => addModels(current, pastedModels(text)));
    return true;
  }
  return <div data-models-field={id} className="grid min-w-0 gap-1.5">
    {editing ? <NewModelEditor key={editing.key} id={id} initial={editing} title="Marca y modelo: el cambio va a todas las filas que lo tienen." action="Guardar" narrow={compact}
      onSave={body => { onReplace(editing.key, namedModel(body.brandName, body.modelName, "checking")); setEditing(null); }} onCancel={() => setEditing(null)} />
      : <AddModelField id={id} label={label} compact={compact} existingIds={[...models, ...alsoForAll].map(model => model.key)} onPaste={onPaste} onEmptyEnter={onEmptyEnter}
        onPick={picked => onChange(current => addModels(current, [pickedModel(picked)]))} />}
    {models.length > 0 && <ul aria-label={name} className="flex flex-wrap gap-1.5">{models.map(model => {
      const failed = model.state === "known" && failedIds.has(model.key), editable = model.state === "new" || model.state === "noBrand";
      const text = <><span className="truncate">{model.label}</span>{model.state === "new" && <span className="shrink-0 text-xs font-medium">nuevo</span>}{model.state === "noBrand" && <span className="shrink-0 text-xs font-medium">falta la marca</span>}</>;
      return <li key={model.key} data-form-model={model.label} data-state={model.state} data-failed={failed || undefined}
        className={`inline-flex min-h-9 max-w-full items-center rounded-full pl-1 pr-0.5 text-sm font-semibold ${failed ? "bg-[#FEF3F2] text-[#B42318] ring-1 ring-[#F4C7C2]" : TONES[model.state]}`}>
        {editable ? <button type="button" data-edit-model onClick={() => edit(model)} aria-label={model.state === "new" ? `Cambiar la marca de ${model.label}, modelo nuevo` : `Escribir la marca de ${model.label}`}
          className={`inline-flex min-h-9 min-w-0 items-center gap-1 rounded-full px-2 ${focus}`}>{text}<Pencil aria-hidden="true" className="size-3.5 shrink-0" /></button>
          : <span className="inline-flex min-w-0 items-center gap-1 px-2">{text}{model.state === "checking" && <Loader2 aria-label="Comprobando" className="size-3.5 shrink-0 motion-safe:animate-spin" />}</span>}
        <button type="button" data-drop-model aria-label={`Quitar ${model.label}`} onClick={() => { onChange(current => current.filter(other => other.key !== model.key)); if (editing?.key === model.key) setEditing(null); }}
          className={`grid size-9 shrink-0 place-items-center rounded-full hover:bg-black/5 ${focus}`}><X aria-hidden="true" className="size-4" /></button>
      </li>; })}</ul>}
  </div>;
}
