import express from "express";
import cors from "cors";
import helmet from "helmet";
import healthRoutes from "./routes/health.routes";
import authRoutes from "./routes/auth.routes";
import meRoutes from "./routes/me.routes";
import adminRoutes from "./routes/admin.routes";
import inventoryRoutes from "./routes/inventory.routes";
import { makeCustomerRouter } from "./routes/customer.routes";
import { makeDashboardRouter } from "./routes/dashboard.routes";
import { makeCompatibilityRouter } from "./routes/compatibility.routes";
import { makeExpenseRouter } from "./routes/expense.routes";
import { makePurchaseRouter } from "./routes/purchase.routes";
import { makeInventoryBatchRouter } from "./routes/inventory-batch.routes";
import { makeInventoryPublicationRouter } from "./routes/inventory-publication.routes";
import { makeInventoryImportRouter } from "./routes/inventory-import.routes";
import { makeInventoryV2Router } from "./routes/inventory-v2.routes";
import catalogRoutes from "./routes/catalog.routes";
import publicCatalogRoutes from "./routes/public-catalog.routes";
import orderRoutes from "./routes/order.routes";
import { makeOwnerStoreRouter } from "./routes/owner-store.routes";
import { makeBusinessProfileRouter } from "./routes/business-profile.routes";
import { makeSalesRouter } from "./routes/sales.routes";
import { makeReceivablesRouter } from "./routes/receivables.routes";
import { makeServiceOrderRouter } from "./routes/service-order.routes";
import { apiErrorHandler, routeNotFound } from "./middlewares/error.middleware";
import { rateLimit } from "express-rate-limit";

const app = express();
// Render is the single trusted hop immediately in front of this service.
// Reassess the hop count if ingress paths change; never trust the entire XFF chain.
app.set("trust proxy", 1);
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { success: false, error: "RATE_LIMITED", message: "Demasiadas solicitudes. Intenta más tarde." },
});

const allowedOrigins = new Set(
  (process.env.CORS_ORIGINS ?? "http://localhost:3000,http://localhost:3001")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);

app.use(helmet());

app.use(
  cors({
    origin(origin, callback) {
      callback(null, !origin || allowedOrigins.has(origin));
    },
    credentials: false,
  })
);

app.use("/api", apiLimiter);
app.use("/api", makeCompatibilityRouter());
app.use("/api", makeExpenseRouter());
// Compras F2c-2: /suppliers, /purchases and /inventory/variants/:id/suppliers, with its own 256 KiB parser (before Inventario v2 and the global one).
app.use("/api", makePurchaseRouter());
// I-11: «Importar / Exportar Excel». The old sheet (/inventory/workbook) was retired: it answers 404.
app.use("/api/inventory", makeInventoryImportRouter());
// Inventario v2 (I-2): /inventory/{categories,products,variants,search,prices}. The routes above and below stay as they were.
app.use("/api/inventory", makeInventoryV2Router());
app.use("/api", makeSalesRouter());
// Cartera (F2-2): /receivables, /customers/:id/{receivables,receipts,credit/apply,opening-debts}, /sales/:id/{due-date,payment-terms}.
app.use("/api", makeReceivablesRouter());
app.use("/api/inventory", makeInventoryBatchRouter());
// C-8: only the photos of the variants; «Publicar en catálogo» (/inventory/publications) was retired.
app.use("/api/inventory", makeInventoryPublicationRouter());
app.use(express.json({ limit: "32kb" }));
app.use(express.urlencoded({ extended: true, limit: "32kb" }));

app.get("/", (_req, res) => {
  res.send("CATALOG API");
});

app.use("/api/health", healthRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/me", meRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/customers", makeCustomerRouter());
app.use("/api/dashboard", makeDashboardRouter());
app.use("/api/catalogs", catalogRoutes);
app.use("/api/store", makeOwnerStoreRouter());
app.use("/api/business-profile", makeBusinessProfileRouter());
app.use("/api/public/catalogs", publicCatalogRoutes);
app.use("/api/orders", orderRoutes);
// Servicio técnico (F4-2): /service-orders and /service-settings.
app.use("/api", makeServiceOrderRouter());

// C-8: /categories, /products, /product-images and /reviews (the catalog of before) answer 404 here.
app.use(routeNotFound);
app.use(apiErrorHandler);

export default app;
