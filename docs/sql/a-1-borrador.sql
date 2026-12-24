-- BORRADOR de A-0. NO APLICAR: no es una migración y no está en prisma/migrations.
-- El paso 5 (A-2c). Los pasos 1 a 4 ya son migraciones: 20261226100000 a 20261226140000 (A-1a) y 20261227100000 (A-1c).
-- Contrato: docs/business-contract.md, sección 13. Probado solo en una base local desechable (23/12/2026).
-- Las dos líneas siguientes lo detienen si alguien lo ejecuta por error; para otro ensayo local, se quitan a mano.
\set ON_ERROR_STOP on
DO $$ BEGIN RAISE EXCEPTION 'BORRADOR_A0_NO_APLICAR'; END $$;


-- ===== borrador_permisos_modulos =====
-- BORRADOR de A-0, no aplicar. Paso 5: invitaciones, permisos ajustados y módulos.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE businesses, business_members IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
CREATE TYPE "BusinessInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED');
CREATE TABLE business_invitations (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text, "businessId" text NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  email varchar(254), role "BusinessRole" NOT NULL CHECK (role <> 'OWNER'), "tokenHash" varchar(64) UNIQUE CHECK ("tokenHash" ~ '^[a-f0-9]{64}$'),
  status "BusinessInvitationStatus" NOT NULL DEFAULT 'PENDING', "expiresAt" timestamp(3) NOT NULL, "invitedById" text NOT NULL, "acceptedById" text, "closedAt" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT business_invitations_state_check CHECK ((status = 'PENDING') = ("closedAt" IS NULL) AND (status = 'ACCEPTED') = ("acceptedById" IS NOT NULL) AND (status <> 'PENDING' OR (email IS NOT NULL AND "tokenHash" IS NOT NULL))),
  CONSTRAINT business_invitations_inviter_fkey FOREIGN KEY ("businessId", "invitedById") REFERENCES business_members("businessId", "userId"),
  CONSTRAINT business_invitations_accepted_fkey FOREIGN KEY ("businessId", "acceptedById") REFERENCES business_members("businessId", "userId"));
CREATE UNIQUE INDEX business_invitations_one_pending ON business_invitations ("businessId", email) WHERE status = 'PENDING';
CREATE TABLE business_role_permissions (
  "businessId" text NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT, role "BusinessRole" NOT NULL CHECK (role NOT IN ('OWNER')),
  permission varchar(60) NOT NULL, allowed boolean NOT NULL, "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("businessId", role, permission));
ALTER TABLE businesses ADD COLUMN profile varchar(30), ADD COLUMN "disabledModules" text[] NOT NULL DEFAULT '{}', ADD COLUMN "accessVersion" integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT businesses_modules_check CHECK ("disabledModules" <@ ARRAY['SELL','INVENTORY','STORE','SERVICE','PARTS','PURCHASES','EXPENSES','CREDIT','TECH_FIELDS']::text[]);
ALTER TABLE business_members ADD COLUMN "displayName" varchar(80);
COMMIT;
