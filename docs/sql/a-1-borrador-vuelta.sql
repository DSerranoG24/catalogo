-- BORRADOR de A-0. NO APLICAR: no es una migración y no está en prisma/migrations.
-- La vuelta atrás del paso 5. La del paso 4 está en a-1c-vuelta.sql y la de los pasos 3 a 1, en a-1a-vuelta.sql. Puede fallar si otra persona ya escribió algo o si hay un segundo negocio: el contrato dice hasta cuándo se puede volver.
-- Contrato: docs/business-contract.md, sección 13. Probado solo en una base local desechable (23/12/2026).
-- Las dos líneas siguientes lo detienen si alguien lo ejecuta por error; para otro ensayo local, se quitan a mano.
\set ON_ERROR_STOP on
DO $$ BEGIN RAISE EXCEPTION 'BORRADOR_A0_NO_APLICAR'; END $$;


-- ===== vuelta del paso 5 (A-2c) =====
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

DROP TABLE business_role_permissions;
DROP TABLE business_invitations;
ALTER TABLE "business_members" DROP COLUMN "displayName";
ALTER TABLE businesses DROP COLUMN profile, DROP COLUMN "disabledModules", DROP COLUMN "accessVersion";
DROP TYPE "BusinessInvitationStatus";
COMMIT;
