"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Lock } from "lucide-react";
import SettingsHeader, { settingsShell } from "@/components/business/SettingsHeader";
import { field, label, Notice, primary, secondary } from "@/components/inventory-v2/shared";
import { heading, panel, Switch } from "@/components/store/ui";
import { apiRequest } from "@/lib/api";
import { parseSettings, serviceFailure, settingsBody, type Errors, type ServiceSettings } from "@/lib/service-ui.mjs";
import { hint, Problem, useServiceCommand } from "./fields";

type Form = { printedTerms: string; reminderDays: string; abandonDays: string; allowCredit?: boolean };
const formOf = (value: ServiceSettings): Form => ({ printedTerms: value.printedTerms ?? "", reminderDays: String(value.reminderDays), abandonDays: String(value.abandonDays), ...(value.charges ? { allowCredit: value.allowCredit } : {}) });
/** Ajustes → Servicio técnico (F4-4): the terms of the receipt and the days. An order keeps the ones of the day it was received. */
export default function ServiceSettingsPage() {
  const [data, setData] = useState<ServiceSettings | null>(null), [form, setForm] = useState<Form | null>(null), [failure, setFailure] = useState<{ title: string; detail: string } | null>(null), [attempt, setAttempt] = useState(0), [errors, setErrors] = useState<Errors>({}), [notice, setNotice] = useState("");
  const reload = () => { setData(null); setForm(null); setFailure(null); setErrors({}); setNotice(""); setAttempt(value => value + 1); }, command = useServiceCommand(reload), busy = Boolean(command.busy);
  useEffect(() => {
    let live = true;
    apiRequest<unknown>("/service-settings").then(parseSettings).then(value => { if (live) { setData(value); setForm(formOf(value)); } }, cause => { if (live) setFailure(serviceFailure(cause)); });
    return () => { live = false; };
  }, [attempt]);
  if (!data || !form) return <main className={settingsShell}><SettingsHeader current="Servicio técnico" />{failure ? <Notice title={failure.title} detail={failure.detail}><button type="button" onClick={reload} className={secondary}>Reintentar</button></Notice> : <p role="status" className={hint}>Cargando los ajustes del taller…</p>}</main>;

  const change = (patch: Partial<typeof form>) => { setForm({ ...form, ...patch }); setNotice(""); setErrors({}); }, changed = JSON.stringify(form) !== JSON.stringify(formOf(data));
  function save(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    const { errors: found, body } = settingsBody(form!);
    setErrors(found); if (!body) return;
    void command.send({ action: "serviceSettings", resourceId: "own", path: "/service-settings", method: "PUT", body: { expectedVersion: data!.version, ...body }, label: "Guardando…" }, reply => { const value = parseSettings(reply); setData(value); setForm(formOf(value)); setNotice("Ajustes guardados. Las condiciones y los días se usan desde la próxima orden."); });
  }
  const days = (name: "reminderDays" | "abandonDays", title: string, text: string) => <label htmlFor={`service-${name}`} className={label}>{title}<span className="flex items-center gap-2"><input id={`service-${name}`} inputMode="numeric" maxLength={4} value={form[name]} disabled={busy} aria-invalid={errors[name] ? true : undefined} aria-describedby={errors[name] ? `service-${name}-error` : undefined} onChange={event => change({ [name]: event.target.value })} className={`${field} !w-24`} /><span className={hint}>días</span></span><Problem id={`service-${name}-error`} text={errors[name]} /><span className={hint}>{text}</span></label>;
  return <main className={settingsShell}><SettingsHeader current="Servicio técnico" />
    <form data-service-settings noValidate onSubmit={save} className="max-w-3xl space-y-5">
      <section aria-labelledby="service-terms-title" className={`${panel} min-w-0`}><h2 id="service-terms-title" className={heading}>Condiciones del informe</h2><p className={`mt-1 ${hint}`}>Estas condiciones salen en el PDF, y resumidas en el mensaje de WhatsApp. El plazo para recoger el equipo siempre sale, aunque no las escribas.</p>
        <label htmlFor="service-terms" className={`${label} mt-4`}>Condiciones<textarea id="service-terms" rows={8} maxLength={4000} value={form.printedTerms} disabled={busy} onChange={event => change({ printedTerms: event.target.value })} placeholder="Ej.: el diagnóstico se cobra aunque no se haga la reparación. Haz copia de tus datos antes de dejar el equipo." className={`${field} py-2.5`} /><Problem id="service-terms-error" text={errors.printedTerms} /></label></section>
      <section aria-labelledby="service-days-title" className={`${panel} min-w-0`}><h2 id="service-days-title" className={heading}>Equipos listos sin recoger</h2><div className="mt-4 grid gap-5 sm:grid-cols-2">
        {days("reminderDays", "Recordar después de", "Los recordatorios llegan en una próxima versión; el plazo ya queda guardado.")}{days("abandonDays", "Considerar abandonado después de", "Cumplido el plazo, la orden aparece en «Para abandono». No se hace nada por sí solo.")}</div></section>
      {form.allowCredit !== undefined && <section aria-labelledby="service-credit-title" className={`${panel} min-w-0`}><h2 id="service-credit-title" className={heading}>Cobro al entregar</h2><div className="mt-3 flex items-center justify-between gap-4"><div className="min-w-0"><p className="font-semibold">Permitir fiado en reparaciones</p><p id="service-credit-text" className={hint}>{form.allowCredit ? "Activado: al entregar puedes dejar un saldo, que queda en la Cartera del cliente." : "Desactivado: para entregar, el cliente paga el total."}</p></div>
        <span data-allow-credit={form.allowCredit}><Switch checked={form.allowCredit} label="Permitir fiado en reparaciones" busy={busy} describedBy="service-credit-text" onToggle={() => change({ allowCredit: !form.allowCredit })} /></span></div></section>}
      {!data.unlockAvailable && <p data-unlock-unavailable className="flex items-start gap-2 rounded-2xl bg-[#FFF6ED] p-4 text-sm text-[#8A3A0C]"><Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />Guardar la contraseña de los equipos está desactivado: falta configurar su clave en el servidor.</p>}
      {command.failureView}<p role="status" className="font-semibold text-[#067647] empty:hidden">{notice}</p>
      <button type="submit" disabled={busy || !changed} className={`${primary} w-full sm:w-auto`}>{command.busy ?? "Guardar"}</button>
    </form></main>;
}
