import { CircleDollarSign, CreditCard, Home, Package, ShoppingCart, SlidersHorizontal, Tag, Wrench, type LucideIcon } from "lucide-react";

export type PanelGroup = "Día a día" | "Productos" | "Dinero" | "Análisis";
export type PanelEntry = {
  id: "inicio" | "vender" | "inventario" | "catalogo" | "gastos" | "cartera" | "servicio" | "ajustes";
  label: string;
  href: string;
  /** Route whose pages also belong to the entry, when it opens one of them. */
  base?: string;
  icon: LucideIcon;
  /** null: shown above the groups (Inicio). */
  group: PanelGroup | null;
  /** Only routes that exist in main are enabled. Turning a module off is a change here, not in the layout. */
  enabled: boolean;
  /** Whether the entry stays in the mobile bottom bar; the rest go to «Más». */
  mobileBar: boolean;
};

export const PANEL_GROUPS: PanelGroup[] = ["Día a día", "Productos", "Dinero", "Análisis"];

export const PANEL_NAVIGATION: PanelEntry[] = [
  { id: "inicio", label: "Inicio", href: "/dashboard", icon: Home, group: null, enabled: true, mobileBar: true },
  { id: "vender", label: "Vender", href: "/dashboard/ventas", icon: ShoppingCart, group: "Día a día", enabled: true, mobileBar: true },
  { id: "inventario", label: "Inventario", href: "/dashboard/inventario", icon: Package, group: "Productos", enabled: true, mobileBar: true },
  { id: "catalogo", label: "Catálogo", href: "/dashboard/catalogo", icon: Tag, group: "Productos", enabled: true, mobileBar: false },
  // Gastos F1a (categories and one-off expenses).
  { id: "gastos", label: "Gastos", href: "/dashboard/gastos", icon: CircleDollarSign, group: "Dinero", enabled: true, mobileBar: false },
  // Cartera F2-4b (what customers owe): in Dinero and, on mobile, in the bottom bar.
  { id: "cartera", label: "Cartera", href: "/dashboard/cartera", icon: CreditCard, group: "Dinero", enabled: true, mobileBar: true },
  // Servicio técnico F4-4 (docs/service-contract.md, 20): last of Dinero, as in the design; on mobile, in «Más».
  { id: "servicio", label: "Servicio técnico", href: "/dashboard/servicio", icon: Wrench, group: "Dinero", enabled: true, mobileBar: false },
  // Ajustes opens «Mi negocio» (C-7); Servicio técnico and Cuenta are its other sections.
  { id: "ajustes", label: "Ajustes", href: "/dashboard/cuenta/negocio", base: "/dashboard/cuenta", icon: SlidersHorizontal, group: "Análisis", enabled: true, mobileBar: false },
];
// Reportes has no route yet and is deliberately absent.

export const enabledEntries = () => PANEL_NAVIGATION.filter(entry => entry.enabled);
export const isEnabled = (id: PanelEntry["id"]) => PANEL_NAVIGATION.some(entry => entry.id === id && entry.enabled);

/** Inicio is active only on /dashboard; the rest also on their sub-routes. */
export function isActive(entry: PanelEntry, pathname: string) {
  const base = entry.base ?? entry.href;
  return base === "/dashboard" ? pathname === "/dashboard" : pathname === base || pathname.startsWith(`${base}/`);
}
