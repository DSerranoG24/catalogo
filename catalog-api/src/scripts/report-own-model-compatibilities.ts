// Inventario I-12 (docs/inventory-v2-contract.md, 9.21): how many compatibilities of each account are with the model of their own variant
// («Forro IP 14 Pro» that «also fits» the IP 14 Pro). The rule lives in model-match.ts, not in SQL, so this is a script. It only reads:
// one READ ONLY transaction per account. It prints ids and counts, never names. The owner runs it; nobody else queries production.
//   npm run build && node dist/scripts/report-own-model-compatibilities.js
import "dotenv/config";
import { Prisma, PrismaClient } from "@prisma/client";
import { ownModelCompatibilities } from "../repositories/item-compatibilities.repository";

export async function reportOwnModelCompatibilities(database: PrismaClient) {
  const owners = await database.$queryRaw<{ ownerId: string }[]>`SELECT DISTINCT "ownerId" FROM compatibility_sets WHERE "retiredAt" IS NULL ORDER BY "ownerId"`;
  const accounts: { ownerId: string; compatibilities: number; variants: number; models: number }[] = [];
  for (const { ownerId } of owners) {
    const hits = await database.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return ownModelCompatibilities(tx, ownerId);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120000 });
    if (hits.length) accounts.push({ ownerId, compatibilities: hits.length, variants: new Set(hits.map(hit => hit.itemId)).size, models: new Set(hits.map(hit => hit.modelId)).size });
  }
  return { accountsChecked: owners.length, total: accounts.reduce((sum, account) => sum + account.compatibilities, 0), accounts };
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("CONFIGURATION_REQUIRED");
  const database = new PrismaClient({ log: [] });
  try { console.log(JSON.stringify(await reportOwnModelCompatibilities(database), null, 2)); }
  finally { await database.$disconnect(); }
}

if (require.main === module) void main().catch(() => {
  console.error("REPORT_FAILED: comprueba la configuración y los permisos. El informe solo lee: no cambió nada.");
  process.exitCode = 1;
});
