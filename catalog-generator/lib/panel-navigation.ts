import { CircleDollarSign, ClipboardList, Cog, CreditCard, Home, Package, ShoppingCart, SlidersHorizontal, Tag, Wrench, type LucideIcon } from "lucide-react";

export type PanelGroup = "Día a día" | "Productos" | "Taller" | "Dinero" | "Análisis";
export type PanelEntry = {
  id: "inicio" | "vender" | "inventario" | "compras" | "catalogo" | "gastos" | "cartera" | "servicio" | "repuestos" | "ajustes";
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

export const PANEL_GROUPS: PanelGroup[] = ["Día a día", "Productos", "Taller", "Dinero", "Análisis"];

export const PANEL_NAVIGATION: PanelEntry[] = [
  { id: "inicio", label: "Inicio", href: "/dashboard", icon: Home, group: null, enabled: true, mobileBar: true },
  { id: "vender", label: "Vender", href: "/dashboard/ventas", icon: ShoppingCart, group: "Día a día", enabled: true, mobileBar: true },
  { id: "inventario", label: "Inventario", href: "/dashboard/inventario", icon: Package, group: "Productos", enabled: true, mobileBar: true },
  // Compras F2c-3 (docs/purchases-contract.md): purchases and suppliers, next to Inventario; on mobile, in «Más».
  { id: "compras", label: "Compras", href: "/dashboard/compras", icon: ClipboardList, group: "Productos", enabled: true, mobileBar: false },
  { id: "catalogo", label: "Catálogo", href: "/dashboard/catalogo", icon: Tag, group: "Productos", enabled: true, mobileBar: false },
  // Taller (F4-4, docs/service-contract.md, 20): Servicio técnico and the Repuestos of F4-3; on mobile, in «Más».
  { id: "servicio", label: "Servicio técnico", href: "/dashboard/servicio", icon: Wrench, group: "Taller", enabled: true, mobileBar: false },
  { id: "repuestos", label: "Repuestos", href: "/dashboard/inventario/repuestos", icon: Cog, group: "Taller", enabled: true, mobileBar: false },
  // Gastos F1a (categories and one-off expenses).
  { id: "gastos", label: "Gastos", href: "/dashboard/gastos", icon: CircleDollarSign, group: "Dinero", enabled: true, mobileBar: false },
  // Cartera F2-4b (what customers owe): in Dinero and, on mobile, in the bottom bar.
  { id: "cartera", label: "Cartera", href: "/dashboard/cartera", icon: CreditCard, group: "Dinero", enabled: true, mobileBar: true },
  // Ajustes opens «Mi negocio» (C-7); Servicio técnico and Cuenta are its other sections.
  { id: "ajustes", label: "Ajustes", href: "/dashboard/cuenta/negocio", base: "/dashboard/cuenta", icon: SlidersHorizontal, group: "Análisis", enabled: true, mobileBar: false },
];
// Reportes has no route yet and is deliberately absent.

export const enabledEntries = () => PANEL_NAVIGATION.filter(entry => entry.enabled);
export const isEnabled = (id: PanelEntry["id"]) => PANEL_NAVIGATION.some(entry => entry.id === id && entry.enabled);

const baseOf = (entry: PanelEntry) => entry.base ?? entry.href;
const contains = (base: string, pathname: string) => base === "/dashboard" ? pathname === "/dashboard" : pathname === base || pathname.startsWith(`${base}/`);
/** Inicio is active only on /dashboard; the rest also on their sub-routes, unless another entry is closer: Repuestos lives under Inventario. */
export function isActive(entry: PanelEntry, pathname: string) {
  const base = baseOf(entry);
  return contains(base, pathname) && !enabledEntries().some(other => baseOf(other).length > base.length && contains(baseOf(other), pathname));
}
