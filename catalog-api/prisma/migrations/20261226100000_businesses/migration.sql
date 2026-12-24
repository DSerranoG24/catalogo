-- A-1a, paso 1 de 5: negocios y miembros. Cada usuario es dueño de un negocio con SU MISMO id.
-- Contrato: docs/business-contract.md, 13. Runbook: docs/despliegue-a-1a.md. No cambia ni borra ninguna fila existente. Vuelta atrás: docs/sql/a-1a-vuelta.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
-- Todos los bloqueos a la vez y sin esperar: si una tabla está ocupada, suelta lo que tomó y vuelve a intentar (hasta ~20 s).
-- Así nunca espera con otra tabla tomada: ni interbloqueos con las ventas en curso ni cola de lecturas detrás de la migración.
DO $$ BEGIN
  FOR i IN 1..200 LOOP
    BEGIN
      LOCK TABLE users IN ACCESS EXCLUSIVE MODE NOWAIT;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN PERFORM pg_sleep(0.05 + random() * 0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'A1_TABLAS_OCUPADAS';
END $$;
CREATE TYPE "BusinessRole" AS ENUM ('OWNER', 'ADMIN', 'SELLER', 'TECHNICIAN', 'STOCK', 'ACCOUNTANT');
CREATE TYPE "BusinessMemberStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TABLE businesses (
  id text PRIMARY KEY,
  "openedAt" timestamp(3), "closedAt" timestamp(3),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE business_members (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "businessId" text NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "userId" text NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  role "BusinessRole" NOT NULL, status "BusinessMemberStatus" NOT NULL DEFAULT 'ACTIVE',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0), "deactivatedAt" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT business_members_status_check CHECK ((status = 'INACTIVE') = ("deactivatedAt" IS NOT NULL)),
  CONSTRAINT "business_members_businessId_userId_key" UNIQUE ("businessId", "userId"));
CREATE INDEX "business_members_userId_status_idx" ON business_members ("userId", status);

-- La API anterior crea usuarios sin saber de negocios. Va antes del llenado: desde aquí nadie inserta usuarios hasta el COMMIT.
CREATE FUNCTION user_own_business() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO businesses (id, "openedAt", "createdAt") VALUES (NEW.id, CASE WHEN coalesce(current_setting('app.join_only', true), '') = 'on' THEN NULL ELSE CURRENT_TIMESTAMP END, NEW."createdAt");
  INSERT INTO business_members ("businessId", "userId", role) VALUES (NEW.id, NEW.id, 'OWNER');
  RETURN NEW;
END $$;
CREATE TRIGGER user_own_business AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION user_own_business();
-- El cierre de la API anterior marca al usuario: su negocio se cierra con él, salvo que ya tenga otro dueño activo.
CREATE FUNCTION user_closes_business() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE businesses b SET "closedAt" = NEW."closedAt", version = version + 1, "updatedAt" = CURRENT_TIMESTAMP WHERE b.id = NEW.id AND b."closedAt" IS NULL
    AND NOT EXISTS (SELECT 1 FROM business_members m WHERE m."businessId" = b.id AND m.role = 'OWNER' AND m.status = 'ACTIVE' AND m."userId" <> NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER user_closes_business AFTER UPDATE OF "closedAt" ON users FOR EACH ROW WHEN (OLD."closedAt" IS NULL AND NEW."closedAt" IS NOT NULL) EXECUTE FUNCTION user_closes_business();

INSERT INTO businesses (id, "openedAt", "closedAt", "createdAt") SELECT id, "createdAt", "closedAt", "createdAt" FROM users;
INSERT INTO business_members ("businessId", "userId", role, "createdAt") SELECT id, id, 'OWNER', "createdAt" FROM users;
DO $$ BEGIN
  IF (SELECT count(*) FROM users) <> (SELECT count(*) FROM businesses) OR (SELECT count(*) FROM users) <> (SELECT count(*) FROM business_members) THEN RAISE EXCEPTION 'A1_BACKFILL'; END IF;
END $$;
-- Reglas de la base, además de las del servidor. Van después del llenado.
-- Un negocio cerrado no se vuelve a abrir, y un miembro nunca se borra ni cambia de negocio o de persona: se desactiva.
CREATE FUNCTION business_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'BUSINESS_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  IF NEW.id <> OLD.id OR (OLD."closedAt" IS NOT NULL AND NEW."closedAt" IS DISTINCT FROM OLD."closedAt") THEN RAISE EXCEPTION 'BUSINESS_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER business_guard BEFORE UPDATE OR DELETE ON businesses FOR EACH ROW EXECUTE FUNCTION business_guard();
CREATE FUNCTION business_member_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (NEW.id, NEW."businessId", NEW."userId") IS DISTINCT FROM (OLD.id, OLD."businessId", OLD."userId") THEN RAISE EXCEPTION 'BUSINESS_MEMBER_IMMUTABLE' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER business_member_guard BEFORE UPDATE OR DELETE ON business_members FOR EACH ROW EXECUTE FUNCTION business_member_guard();
-- Un negocio abierto tiene siempre un dueño activo. Se mira al terminar la transacción y bloqueando el negocio: si dos dueños salen a la vez, queda uno.
CREATE FUNCTION business_keeps_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target text := CASE WHEN TG_TABLE_NAME = 'businesses' THEN to_jsonb(NEW) ->> 'id' ELSE to_jsonb(NEW) ->> 'businessId' END;
BEGIN
  PERFORM 1 FROM businesses WHERE id = target AND "closedAt" IS NULL FOR NO KEY UPDATE;
  IF FOUND AND NOT EXISTS (SELECT 1 FROM business_members WHERE "businessId" = target AND role = 'OWNER' AND status = 'ACTIVE') THEN RAISE EXCEPTION 'LAST_OWNER' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER business_keeps_owner AFTER INSERT ON businesses DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION business_keeps_owner();
CREATE CONSTRAINT TRIGGER business_member_keeps_owner AFTER UPDATE ON business_members DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.role = 'OWNER' AND OLD.status = 'ACTIVE' AND (NEW.role <> 'OWNER' OR NEW.status <> 'ACTIVE')) EXECUTE FUNCTION business_keeps_owner();
COMMIT;
