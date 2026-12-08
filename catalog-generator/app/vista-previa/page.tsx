import type { Metadata } from "next";
import { Suspense } from "react";
import StorePreviewFrame from "@/components/store/StorePreviewFrame";

// The frame of the preview of Catálogo (C-6). It has nothing public: what it shows comes from /store/preview with the owner's session.
export const metadata: Metadata = { title: "Vista previa de la tienda", robots: { index: false, follow: false } };

export default function StorePreviewPage() {
  return <Suspense fallback={null}><StorePreviewFrame /></Suspense>;
}
