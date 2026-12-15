import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Resolve public metadata (and missing resources) before streaming a successful response.
  htmlLimitedBots: /.*/,
  // C-6: one store per account, in /dashboard/catalogo. C-8 retired the old screens per catalog: their links (bookmarks, history) land there.
  // Not permanent, so that a browser does not keep it if the path is ever used again (scripts/verify-retired-routes.mjs).
  async redirects() {
    // I-11: the sheet of batches was replaced by «Importar / Exportar Excel».
    return [{ source: "/dashboard/catalogos/:path*", destination: "/dashboard/catalogo", permanent: false }, { source: "/dashboard/inventario/lotes", destination: "/dashboard/inventario/importar", permanent: false }];
  },
  async headers() {
    const headers = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ];

    if (process.env.NODE_ENV === "production") {
      headers.push({ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" });
    }

    return [{ source: "/:path*", headers }, // The preview of Catálogo is framed by the panel itself.
      { source: "/vista-previa", headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }, { key: "Cache-Control", value: "private, no-store, max-age=0" }] }, { source: "/admin/:path*", headers: [{ key: "Cache-Control", value: "private, no-store, max-age=0" }] }, ...["/verificar-correo", "/restablecer-contrasena", "/recuperar-contrasena"].map(source => ({
      source, headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "Cache-Control", value: "private, no-store, max-age=0" }],
    }))];
  },
};

export default nextConfig;
