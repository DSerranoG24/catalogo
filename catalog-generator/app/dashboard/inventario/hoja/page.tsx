import Link from "next/link";
import { Download } from "lucide-react";

// I-3 (contract 5.4): editing in the spreadsheet grid is retired from the interface. The saved workbooks
// (inventory_workbooks) stay untouched as history; importing and exporting go through the INV1 batches.
export default function InventorySheetRetiredPage() {
  return <main className="vy-theme mx-auto w-full max-w-3xl space-y-4 px-4 pb-28 pt-8 sm:px-8">
    <section role="status" data-sheet-retired className="space-y-3 rounded-3xl border border-[#D6E2FF] bg-[#F3F7FF] p-6">
      <h1 className="text-2xl font-bold text-[var(--vy-text)]">La hoja de cálculo ya no se edita aquí</h1>
      <p className="text-[var(--vy-text-muted)]">Para cambiar muchos productos a la vez, descarga tu inventario en Excel, edítalo y súbelo con vista previa desde Importar / Exportar.</p>
      <Link href="/dashboard/inventario/lotes" className="inline-flex min-h-12 items-center gap-2 rounded-2xl bg-[var(--vy-blue-600)] px-5 font-semibold text-white hover:bg-[var(--vy-blue-700)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--vy-blue-600)]">
        <Download aria-hidden="true" className="size-5" />Ir a Importar / Exportar</Link>
      <p><Link href="/dashboard/inventario" className="inline-flex min-h-11 items-center font-semibold text-[var(--vy-blue-600)] underline">Volver al inventario</Link></p>
    </section>
  </main>;
}
